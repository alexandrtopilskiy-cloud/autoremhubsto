import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "../db";
import { UserError } from "../errors";
import { isLocalRuntime } from "../local-runtime";
import { authenticateArhToken } from "./arh-connection";
import { ensureAuthority } from "./arh-reservation";
import { parseReservationDetails } from "./arh-reservation-details";
import { lockSchedule } from "./order-booking";
import { addPaymentInTransaction, createOrderInTransaction, paymentSchema, postOrderInTransaction, totalsOf } from "./orders";
import { activeEmployeeWhere } from "./employees";
import { checkAvailable, lockMaterial } from "./material-ledger";
import { amountDiscount, emptyLocalProduction, localProductionInput, productionInput, productionSnapshot, validProductionTransition, type LocalProduction, type ProductionSnapshot } from "./arh-production-contract";

type Tx = Prisma.TransactionClient;
export class ProductionError extends Error {
  constructor(public readonly code: string) { super(code); }
}
const fail = (code: string): never => { throw new ProductionError(code); };
const json = (v: unknown) => v as Prisma.InputJsonValue;

async function validateLocal(tx: Tx, companyId: string, snapshot: ProductionSnapshot, local: LocalProduction) {
  const employees = await tx.employee.findMany({
    where: { ...activeEmployeeWhere(companyId), id: { in: [local.managerId, ...local.works.map(w => w.executorId)].filter((id): id is string => !!id) } },
    select: { id: true, kind: true },
  });
  const kinds = new Map(employees.map(e => [e.id, e.kind]));
  if (local.managerId && kinds.get(local.managerId) !== "MANAGER") fail("invalid_manager");
  if (local.works.some(w => !snapshot.works.some(s => s.operationId === w.operationId) ||
      (w.executorId && kinds.get(w.executorId) !== "EXECUTOR"))) fail("invalid_mechanic");
  const products = await tx.product.findMany({
    where: { companyId, id: { in: local.parts.map(p => p.productId) } }, select: { id: true, unit: true },
  });
  if (local.parts.some(p => {
    const line = snapshot.parts.find(s => s.lineId === p.lineId);
    return !line || line.fromManager || !products.some(x => x.id === p.productId && x.unit.toLowerCase().trim() === line.unit.toLowerCase().trim());
  })) fail("invalid_part_mapping");
}

async function prepareOrder(tx: Tx, companyId: string, reservation: { detailsSnapshot: unknown }, snapshot: ProductionSnapshot, local: LocalProduction, issuedAt: Date) {
  const details = parseReservationDetails(reservation.detailsSnapshot);
  if (!details || details.requestNumber !== snapshot.requestNumber) return fail("missing_vehicle_details");
  if (!local.managerId) return fail("manager_required");
  if (!snapshot.acceptedAt) return fail("invalid_acceptance_time");
  const acceptedAt = new Date(snapshot.acceptedAt);
  if (acceptedAt > issuedAt) return fail("invalid_acceptance_time");
  await validateLocal(tx, companyId, snapshot, local);
  if (!snapshot.works.length || snapshot.works.some(w => w.amount === null || w.hourlyRate === null ||
      Number(w.normHours) <= 0 || Number(w.quantity) <= 0)) return fail("invalid_work_amount");
  const amount = snapshot.works.reduce((sum,w) => sum + (w.amount ?? 0),0) +
    snapshot.parts.reduce((sum,p) => sum + p.amount,0);
  if (amount !== snapshot.amount) return fail("amount_mismatch");
  const workLines = snapshot.works.map((w,position) => {
    const assigned = local.works.find(a => a.operationId === w.operationId);
    if (!assigned?.executorId || assigned.actualMinutes === null) return fail("mechanic_time_required");
    const normHours = new Prisma.Decimal(w.normHours).mul(w.quantity);
    if (normHours.greaterThan(999999999)) return fail("norm_out_of_range");
    const price = w.hourlyRate!;
    const discountSum = amountDiscount(Number(normHours), price, w.amount!);
    if (discountSum === null) return fail("invalid_work_amount");
    return { position, name: w.name, normHours, unitNormHours: w.normHours, multiplicity: w.quantity,
      actualMinutes: assigned.actualMinutes, price, discountSum, executorId: assigned.executorId, managerId: local.managerId };
  });
  const partLines = [];
  for (const [position,p] of snapshot.parts.entries()) {
    if (Number(p.quantity) <= 0) return fail("invalid_part_quantity");
    let productId: string | null = null;
    if (!p.fromManager) {
      productId = local.parts.find(x => x.lineId === p.lineId)?.productId ?? null;
      if (!productId) return fail("part_mapping_required");
    }
    const price = p.fromManager ? 0 : p.price;
    const discountSum = amountDiscount(Number(p.quantity),price,p.amount);
    if (discountSum === null) return fail("invalid_part_amount");
    partLines.push({ position, productId, name:p.name, article:p.article || null, brand:p.brand || null,
      unit:p.unit || null, qty:p.quantity, price, discountSum, managerId:local.managerId,
      note:p.fromManager ? "ЗЧ от УК · без списания склада СТО" : "ЗЧ СТО · АвтоРемХаб" });
  }
  try {
    await lockMaterial(tx, companyId);
    await checkAvailable(tx, companyId, partLines.flatMap(p => p.productId ? [{ productId: p.productId, qty: new Prisma.Decimal(p.qty) }] : []));
  } catch (e) {
    if (e instanceof UserError) return fail("insufficient_stock");
    throw e;
  }
  return { details, workLines, partLines, managerId: local.managerId, acceptedAt };
}

async function makeOrder(tx: Tx, companyId: string, reservation: { detailsSnapshot: unknown }, snapshot: ProductionSnapshot, local: LocalProduction, issuedAt: Date) {
  const { details, workLines, partLines, managerId, acceptedAt } = await prepareOrder(tx, companyId, reservation, snapshot, local, issuedAt);
  const order = await createOrderInTransaction(tx, companyId, {
    clientId: details.clientId, vehicleId: details.vehicleId, reason: snapshot.requestNumber, managerId,
    ...(snapshot.mileage !== null ? { mileage: snapshot.mileage } : {}),
  });
  await tx.workOrder.update({ where: { id: order.id }, data: { acceptedAt } });
  await tx.workOrderWork.createMany({ data: workLines.map(w => ({ ...w, orderId: order.id })) });
  if (partLines.length) await tx.workOrderItem.createMany({ data: partLines.map(p => ({ ...p, orderId: order.id })) });
  // This is the ordinary posting path, including stock movements, in the same transaction.
  await postOrderInTransaction(tx, companyId, order.id, issuedAt);
  return order.id;
}

/** Validate the exact latest acknowledged snapshot without creating an order or writing stock. */
export async function checkArhProductionReadiness(token: string, reservationId: string, raw: unknown) {
  if (isLocalRuntime() || process.env.STO_ARH_PRODUCTION_WRITES !== "1") return fail("production_disabled");
  const input = productionInput.parse(raw);
  if (input.stage !== 5 && input.stage !== 6) return fail("invalid_transition");
  const context = await authenticateArhToken(token);
  if (!context || context.connectionId !== input.connectionId) return fail("unauthorized");
  const companyId = context.companyId;
  return prisma.$transaction(async tx => {
    await ensureAuthority(tx, context, token);
    const reservation = await tx.arhReservation.findFirst({ where: { companyId, id: reservationId, connectionId: input.connectionId, requestId: input.requestId } });
    if (!reservation || reservation.state !== "CONFIRMED") return fail("confirmed_reservation_required");
    const previous = await tx.arhProduction.findUnique({ where: { companyId_reservationId: { companyId, reservationId } } });
    if (!previous || previous.stage !== input.stage || previous.revision !== input.revision ||
        JSON.stringify(productionSnapshot.parse(previous.snapshot)) !== JSON.stringify(input.snapshot)) return fail("production_snapshot_stale");
    const acknowledged = await tx.arhProductionReceipt.findUnique({ where: {
      companyId_reservationId_commandId: { companyId, reservationId, commandId: input.commandId },
    } });
    if (!acknowledged || acknowledged.payloadHash !== createHash("sha256").update(JSON.stringify(input)).digest("hex")) return fail("production_snapshot_stale");
    await prepareOrder(tx, companyId, reservation, input.snapshot, localProductionInput.parse(previous.localData), new Date());
    return { version: 1, ready: true, connectionId: input.connectionId, requestId: input.requestId,
      reservationId, commandId: input.commandId, revision: input.revision, stage: input.stage };
  }, { timeout: 12000 });
}

export async function applyArhProduction(token: string, reservationId: string, raw: unknown) {
  if (isLocalRuntime() || process.env.STO_ARH_PRODUCTION_WRITES !== "1") return fail("production_disabled");
  const input = productionInput.parse(raw);
  const context = await authenticateArhToken(token);
  if (!context || context.connectionId !== input.connectionId) return fail("unauthorized");
  const companyId = context.companyId;
  const hash = createHash("sha256").update(JSON.stringify(input)).digest("hex");
  return prisma.$transaction(async tx => {
    await ensureAuthority(tx, context, token);
    const reservation = await tx.arhReservation.findFirst({ where: { companyId, id: reservationId, connectionId: input.connectionId, requestId: input.requestId } });
    if (!reservation || reservation.state !== "CONFIRMED") return fail("confirmed_reservation_required");
    const where = { companyId_reservationId: { companyId, reservationId } };
    const priorReceipt = await tx.arhProductionReceipt.findUnique({ where: {
      companyId_reservationId_commandId: { companyId, reservationId, commandId: input.commandId },
    } });
    if (priorReceipt) {
      if (priorReceipt.payloadHash !== hash) return fail("idempotency_conflict");
      return priorReceipt.receipt;
    }
    const previous = await tx.arhProduction.findUnique({ where });
    // Equality with the reservation's confirm revision is valid for initial stage 4.
    if (input.revision < reservation.requestRevision || (previous && input.revision <= previous.revision)) return fail("stale_revision");
    if (!validProductionTransition(previous?.stage ?? null, input.stage)) return fail("invalid_transition");
    const local = localProductionInput.parse(previous?.localData ?? emptyLocalProduction);
    // A payment is a separate accounting movement, not a new order or stock posting.
    if (input.stage === 10) {
      const payment = input.payment;
      if (!previous?.orderId || !payment || previous.orderId !== payment.orderId) return fail("payment_order_mismatch");
      if (JSON.stringify(productionSnapshot.parse(previous.snapshot)) !== JSON.stringify(input.snapshot)) return fail("production_snapshot_stale");
      const order = await tx.workOrder.findFirst({ where: { companyId, id: previous.orderId, status: "POSTED" },
        include: { works: true, items: true, payments: true } });
      if (!order) return fail("payment_order_mismatch");
      if (order.payments.length) return fail("payment_already_exists");
      if (totalsOf(order).total !== input.snapshot.amount || payment.amount < input.snapshot.amount) return fail("payment_amount_mismatch");
      const paidAt = new Date(`${payment.paidAt}T00:00:00.000Z`);
      await addPaymentInTransaction(tx, companyId, order.id, paymentSchema.parse({
        amount: payment.amount, method: "BANK_TRANSFER", comment: `АвтоРемХаб · счёт ${payment.invoiceNumber}`,
      }), paidAt);
      await tx.arhProduction.update({ where, data: { stage: 10, revision: input.revision } });
      const receipt = { version: 1, connectionId: input.connectionId, requestId: input.requestId, reservationId,
        commandId: input.commandId, revision: input.revision, stage: input.stage, orderId: order.id };
      await tx.arhProductionReceipt.create({ data: { companyId, reservationId, commandId: input.commandId,
        revision: input.revision, payloadHash: hash, receipt: json(receipt) } });
      return receipt;
    }
    // Keep assignments only while the matching line and its identity persist.
    const old = previous ? productionSnapshot.parse(previous.snapshot) : null;
    const next = input.snapshot;
    local.works = local.works.filter(w => {
      const before = old?.works.find(x => x.operationId === w.operationId);
      const after = next.works.find(x => x.operationId === w.operationId);
      return before && after && before.name === after.name && before.normHours === after.normHours && before.quantity === after.quantity;
    });
    local.parts = local.parts.filter(p => {
      const before = old?.parts.find(x => x.lineId === p.lineId);
      const after = next.parts.find(x => x.lineId === p.lineId);
      return before && after && !after.fromManager && before.article === after.article && before.brand === after.brand &&
        before.name === after.name && before.unit === after.unit;
    });
    let orderId: string | null = null;
    if (input.stage === 7) orderId = await makeOrder(tx, companyId, reservation, next, local, new Date(input.occurredAt));
    await tx.arhProduction.upsert({ where, create: { companyId, reservationId, revision: input.revision,
      stage: input.stage, snapshot: json(next), localData: json(local), orderId },
      update: { revision: input.revision, stage: input.stage, snapshot: json(next), localData: json(local), orderId } });
    const receipt = { version: 1, connectionId: input.connectionId, requestId: input.requestId, reservationId,
      commandId: input.commandId, revision: input.revision, stage: input.stage, orderId };
    await tx.arhProductionReceipt.create({ data:{ companyId, reservationId, commandId:input.commandId, revision:input.revision,
      payloadHash:hash, receipt:json(receipt) } });
    return receipt;
  }, { timeout: 12000 });
}

export async function saveArhProductionLocal(companyId: string, appointmentId: string, revision: number, localRevision: number, raw: unknown) {
  if (isLocalRuntime() || process.env.STO_ARH_PRODUCTION_WRITES !== "1") throw new UserError("Производственный учёт ARH выключен");
  const local = localProductionInput.parse(raw);
  try {
    await prisma.$transaction(async tx => {
      await lockSchedule(tx,companyId);
      const link = await tx.arhReservationSegment.findFirst({ where:{ companyId, appointmentId },
        include:{ reservation:{ include:{ production:true } } } });
      const p = link?.reservation.production;
      if (!p || link?.reservation.state !== "CONFIRMED" || p.stage >= 7 || p.revision !== revision || p.localRevision !== localRevision)
        throw new UserError("Запись изменилась. Обновите страницу");
      await validateLocal(tx, companyId, productionSnapshot.parse(p.snapshot), local);
      await tx.arhProduction.update({ where:{ companyId_reservationId:{ companyId, reservationId:p.reservationId } }, data:{ localData:json(local), localRevision:{ increment:1 } } });
    });
  } catch (e) {
    if (e instanceof ProductionError) throw new UserError("Проверьте механика, менеджера, номенклатуру и единицы измерения");
    throw e;
  }
}
