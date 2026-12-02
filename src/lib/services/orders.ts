import { z } from "zod";
import { Prisma, type OrderStage } from "@prisma/client";
import { prisma } from "../db";
import { nextNumber } from "../counters";
import { UserError } from "../errors";
import { orderTotals } from "../money";
import { executorReward, managerReward, orderLines } from "../pay-scheme";
import { ownClient, ownAssignedEmployee, ownOrder, ownOrganization, ownVehicle } from "../tenant";
import { defaultCashbox } from "./cash";
import { averageCosts, returnOrderToStock, writeOffOrder } from "./stock";
import { pricing } from "./prices";
import { saveOrderBooking, type BookingFields } from "./order-booking";

export const STAGES: { value: OrderStage; label: string }[] = [
  { value: "NEW", label: "Новый" },
  { value: "APPROVING", label: "Согласование" },
  { value: "IN_WORK", label: "В работе" },
  { value: "READY", label: "Готов" },
  { value: "CLOSED", label: "Закрыт" },
];

export const stageLabel = (s: OrderStage) => STAGES.find((x) => x.value === s)?.label ?? s;

const optId = z
  .string()
  .optional()
  .transform((v) => (v ? v : null));
const optText = z
  .string()
  .trim()
  .optional()
  .transform((v) => (v ? v : null));
const kop = z.coerce.number().int("Сумма в копейках");
const percent = z.coerce.number().int().min(0).max(100).default(0);
const decimal = z.coerce.number().positive("Должно быть больше нуля");

export const orderHeaderSchema = z.object({
  clientId: z.string().min(1, "Выберите клиента"),
  vehicleId: optId,
  organizationId: optId,
  managerId: optId,
  mileage: z
    .union([z.literal(""), z.coerce.number().int().min(0)])
    .optional()
    .transform((v) => (v === "" || v === undefined ? null : v)),
  reason: optText,
  comment: optText,
});

export const workLineSchema = z.object({
  name: z.string().trim().min(1, "Укажите работу"),
  normHours: decimal.default(1),
  price: kop.min(0),
  discount: percent,
  executorId: optId,
  workId: optId,
});

export const itemLineSchema = z.object({
  name: z.string().trim().min(1, "Укажите товар"),
  article: optText,
  qty: decimal.default(1),
  price: kop.min(0),
  discount: percent,
  productId: optId,
});

export const paymentSchema = z.object({
  amount: kop.refine((v) => v !== 0, "Сумма не может быть нулевой"),
  method: z.enum(["CASH", "CARD", "BANK_TRANSFER", "SBP"]),
  cashboxId: optId,
  comment: optText,
});

type Tx = Prisma.TransactionClient;

async function checkRefs(
  tx: Tx,
  companyId: string,
  h: { clientId: string; vehicleId: string | null; organizationId: string | null; managerId: string | null },
  previousManagerId?: string | null,
) {
  await ownClient(tx, companyId, h.clientId);
  if (h.vehicleId) {
    const v = await ownVehicle(tx, companyId, h.vehicleId);
    if (v.clientId !== h.clientId) throw new UserError("Автомобиль принадлежит другому клиенту");
  }
  if (h.organizationId) await ownOrganization(tx, companyId, h.organizationId);
  if (h.managerId && h.managerId !== previousManagerId) await ownAssignedEmployee(tx, companyId, h.managerId);
}

export async function editableOrder(tx: Tx, companyId: string, orderId: string) {
  const o = await ownOrder(tx, companyId, orderId);
  if (o.status === "POSTED") throw new UserError("Заказ-наряд проведён. Сначала отмените проведение.");
  return o;
}

export async function createOrderInTransaction(tx: Tx, companyId: string, input: unknown, booking?: BookingFields | BookingFields[]) {
  const data = orderHeaderSchema.parse(input);
  await checkRefs(tx, companyId, data);
  const organizationId =
    data.organizationId ??
    (await tx.organization.findFirst({ where: { companyId }, orderBy: { createdAt: "asc" } }))?.id ??
    null;
  const number = await nextNumber(tx, companyId, "workOrder");
  const order = await tx.workOrder.create({ data: { ...data, organizationId, companyId, number } });
  const bookings = booking ? Array.isArray(booking) ? booking : [booking] : [];
  for (const slot of bookings) {
    if (Object.values(slot).some(Boolean)) await saveOrderBooking(tx, order, slot);
  }
  return order;
}

export async function createOrder(companyId: string, input: unknown, booking?: BookingFields | BookingFields[]) {
  return prisma.$transaction((tx) => createOrderInTransaction(tx, companyId, input, booking));
}

export async function updateOrderHeader(companyId: string, orderId: string, input: unknown) {
  const data = orderHeaderSchema.parse(input);
  return prisma.$transaction(async (tx) => {
    const previous = await lockEditableOrder(tx, companyId, orderId);
    await checkRefs(tx, companyId, data, previous.managerId);
    const order = await tx.workOrder.update({ where: { id: orderId }, data });
    if (previous.clientId !== order.clientId || previous.vehicleId !== order.vehicleId) {
      await tx.appointment.updateMany({
        where: { companyId, orderId },
        data: { clientId: order.clientId, vehicleId: order.vehicleId },
      });
    }
    return order;
  });
}

export async function listOrders(companyId: string, f: { stage?: OrderStage; q?: string } = {}) {
  const q = f.q?.trim();
  const num = q && /^\d+$/.test(q) ? Number(q) : null;
  const orders = await prisma.workOrder.findMany({
    where: {
      companyId,
      ...(f.stage ? { stage: f.stage } : {}),
      ...(q
        ? {
            OR: [
              ...(num !== null ? [{ number: num }] : []),
              { client: { name: { contains: q, mode: "insensitive" as const } } },
              { client: { phone: { contains: q } } },
              { vehicle: { plate: { contains: q.toUpperCase().replace(/\s+/g, "") } } },
            ],
          }
        : {}),
    },
    include: { client: true, vehicle: true, works: true, items: true, payments: true },
    orderBy: { number: "desc" },
    take: 200,
  });
  return orders.map((o) => ({ ...o, totals: totalsOf(o) }));
}

/** Свод по клиенту для вкладки наряда: все его наряды с суммами, число визитов, сколько потратил и долг. */
export async function clientOrderStats(companyId: string, clientId: string) {
  await ownClient(prisma, companyId, clientId);
  const orders = (
    await prisma.workOrder.findMany({
      where: { companyId, clientId },
      include: { vehicle: true, appointments: { select: { stage: true, startAt: true, endAt: true } }, works: true, items: true, payments: true },
      orderBy: { acceptedAt: "desc" },
    })
  ).map((o) => ({ ...o, totals: totalsOf(o) }));
  const total = orders.reduce((s, o) => s + o.totals.total, 0);
  return {
    orders,
    visits: orders.length,
    total,
    paid: orders.reduce((s, o) => s + o.totals.paid, 0),
    due: orders.reduce((s, o) => s + Math.max(0, o.totals.due), 0),
    average: orders.length ? Math.round(total / orders.length) : 0,
    first: orders.at(-1)?.acceptedAt ?? null,
  };
}

type WithLines = {
  works: { normHours: Prisma.Decimal; price: number; discount: number; discountSum?: number | null }[];
  items: { qty: Prisma.Decimal; price: number; discount: number; discountSum?: number | null }[];
  payments: { amount: number }[];
};

export function totalsOf(o: WithLines) {
  return orderTotals({
    works: o.works.map((w) => ({ qty: Number(w.normHours), price: w.price, discount: w.discount, discountSum: w.discountSum })),
    items: o.items.map((i) => ({ qty: Number(i.qty), price: i.price, discount: i.discount, discountSum: i.discountSum })),
    payments: o.payments,
  });
}

export async function getOrder(companyId: string, orderId: string) {
  await ownOrder(prisma, companyId, orderId);
  const o = await prisma.workOrder.findUniqueOrThrow({
    where: { id: orderId },
    include: {
      client: { include: { vehicles: true } },
      vehicle: true,
      organization: true,
      manager: true,
      appointments: { include: { workplace: true }, orderBy: [{ startAt: "asc" }, { id: "asc" }] },
      works: { orderBy: [{ position: "asc" }, { id: "asc" }], include: { executor: true, work: { include: { group: true } } } },
      items: { orderBy: [{ position: "asc" }, { id: "asc" }], include: { product: { include: { group: true } } } },
      payments: { orderBy: { paidAt: "asc" }, include: { cashbox: true } },
    },
  });
  return { ...o, totals: totalsOf(o) };
}

export async function addWork(companyId: string, orderId: string, input: unknown) {
  const data = workLineSchema.parse(input);
  return prisma.$transaction(async (tx) => {
    await editableOrder(tx, companyId, orderId);
    if (data.executorId) await ownAssignedEmployee(tx, companyId, data.executorId);
    if (data.workId && !(await tx.work.findFirst({ where: { id: data.workId, companyId } })))
      throw new UserError("Работа не найдена в справочнике");
    const position = await tx.workOrderWork.count({ where: { orderId } });
    return tx.workOrderWork.create({ data: { ...data, orderId, position } });
  });
}

export async function removeWork(companyId: string, orderId: string, lineId: string) {
  return prisma.$transaction(async (tx) => {
    await lockEditableOrder(tx, companyId, orderId);
    await tx.workOrderWork.deleteMany({ where: { id: lineId, orderId } });
  });
}

export async function addItem(companyId: string, orderId: string, input: unknown) {
  const data = itemLineSchema.parse(input);
  return prisma.$transaction(async (tx) => {
    await editableOrder(tx, companyId, orderId);
    if (data.productId && !(await tx.product.findFirst({ where: { id: data.productId, companyId } })))
      throw new UserError("Товар не найден в номенклатуре");
    const position = await tx.workOrderItem.count({ where: { orderId } });
    return tx.workOrderItem.create({ data: { ...data, orderId, position } });
  });
}

export async function removeItem(companyId: string, orderId: string, lineId: string) {
  return prisma.$transaction(async (tx) => {
    await lockEditableOrder(tx, companyId, orderId);
    await tx.workOrderItem.deleteMany({ where: { id: lineId, orderId } });
  });
}

/** Оплата или возврат (отрицательная сумма). Возврат не может превышать оплаченное. */
export async function addPayment(companyId: string, orderId: string, input: unknown) {
  const data = paymentSchema.parse(input);
  return prisma.$transaction(async (tx) => {
    await ownOrder(tx, companyId, orderId);
    if (data.amount < 0) {
      const paid = await tx.payment.aggregate({ where: { orderId }, _sum: { amount: true } });
      if ((paid._sum.amount ?? 0) + data.amount < 0) throw new UserError("Возврат больше оплаченной суммы");
    }
    const cashboxId = data.cashboxId
      ? (await tx.cashbox.findFirst({ where: { id: data.cashboxId, companyId } }))?.id
      : (await defaultCashbox(tx, companyId, data.method))?.id;
    if (data.cashboxId && !cashboxId) throw new UserError("Касса не найдена");
    return tx.payment.create({ data: { ...data, cashboxId: cashboxId ?? null, orderId, companyId } });
  });
}

export async function setStage(companyId: string, orderId: string, stage: OrderStage) {
  return prisma.$transaction(async (tx) => {
    const o = await ownOrder(tx, companyId, orderId);
    if (o.status === "POSTED") throw new UserError("Заказ-наряд проведён. Сначала отмените проведение.");
    if (stage === "CLOSED") throw new UserError("Чтобы закрыть заказ-наряд, проведите его");
    return tx.workOrder.update({ where: { id: orderId }, data: { stage } });
  });
}

/** Провести: документ закрывается и становится нередактируемым. */
export async function postOrder(companyId: string, orderId: string) {
  return prisma.$transaction(async (tx) => {
    const o = await lockEditableOrder(tx, companyId, orderId);
    const lines =
      (await tx.workOrderWork.count({ where: { orderId: o.id } })) +
      (await tx.workOrderItem.count({ where: { orderId: o.id } }));
    if (lines === 0) throw new UserError("Добавьте хотя бы одну работу или товар");
    const closedAt = new Date();
    await writeOffOrder(tx, companyId, orderId, closedAt);
    return tx.workOrder.update({
      where: { id: orderId },
      data: { status: "POSTED", stage: "CLOSED", closedAt },
    });
  });
}

export async function unpostOrder(companyId: string, orderId: string) {
  return prisma.$transaction(async (tx) => {
    const o = await ownOrder(tx, companyId, orderId);
    if (o.status !== "POSTED") return o;
    await returnOrderToStock(tx, companyId, orderId);
    return tx.workOrder.update({
      where: { id: orderId },
      data: { status: "DRAFT", stage: "READY", closedAt: null },
    });
  });
}

export const fromCatalogSchema = z.object({
  refId: z.string().min(1, "Выберите позицию из справочника"),
  qty: decimal.default(1),
  discount: percent,
  executorId: optId,
});

/** Take the tenant's write fence before locking the document, in the same order as desktop synchronization. */
export async function lockEditableOrder(tx: Tx, companyId: string, orderId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended(${companyId}, 61123))`;
  await tx.$queryRaw`SELECT id FROM "WorkOrder" WHERE id = ${orderId} AND "companyId" = ${companyId} FOR NO KEY UPDATE`;
  return editableOrder(tx, companyId, orderId);
}

/** A fixed-price catalog entry is billed as one unit per repetition. */
export async function addWorkFromCatalog(companyId: string, orderId: string, input: unknown, transaction?: Tx) {
  const data = fromCatalogSchema.extend({ discount: percent.optional() }).parse(input);
  const save = async (tx: Tx) => {
    const order = await lockEditableOrder(tx, companyId, orderId);
    const w = await tx.work.findFirst({ where: { id: data.refId, companyId } });
    if (!w) throw new UserError("Работа не найдена в справочнике");
    if (data.executorId) await ownAssignedEmployee(tx, companyId, data.executorId);
    const [prices, client, last] = await Promise.all([
      pricing(tx, companyId, order.clientId),
      data.discount === undefined ? ownClient(tx, companyId, order.clientId) : null,
      tx.workOrderWork.aggregate({ where: { orderId }, _max: { position: true } }),
    ]);
    const fixed = w.price > 0;
    const unitNormHours = fixed ? 1 : Number(w.normHours ?? 1);
    const multiplicity = new Prisma.Decimal(data.qty).toDecimalPlaces(2);
    const normHours = new Prisma.Decimal(unitNormHours).mul(multiplicity).toDecimalPlaces(2);
    if (multiplicity.lt(0.01) || multiplicity.gt(999999.99)) throw new UserError("Кратность вне допустимого диапазона");
    if (normHours.lt(0.01) || normHours.gt(999999.99)) throw new UserError("Итоговая норма времени вне допустимого диапазона");
    return tx.workOrderWork.create({
      data: {
        orderId, workId: w.id, name: w.name, unitNormHours, multiplicity, normHours,
        price: fixed ? w.price : prices.hourPrice, discount: data.discount ?? client?.discount ?? 0,
        executorId: data.executorId, position: (last._max.position ?? -1) + 1,
      },
    });
  };
  return transaction ? save(transaction) : prisma.$transaction(save);
}

export async function addItemFromCatalog(companyId: string, orderId: string, input: unknown, transaction?: Tx) {
  const data = fromCatalogSchema.extend({ discount: percent.optional() }).parse(input);
  const save = async (tx: Tx) => {
    const order = await lockEditableOrder(tx, companyId, orderId);
    const p = await tx.product.findFirst({ where: { id: data.refId, companyId } });
    if (!p) throw new UserError("Товар не найден в номенклатуре");
    const [prices, client, last] = await Promise.all([
      pricing(tx, companyId, order.clientId),
      data.discount === undefined ? ownClient(tx, companyId, order.clientId) : null,
      tx.workOrderItem.aggregate({ where: { orderId }, _max: { position: true } }),
    ]);
    return tx.workOrderItem.create({
      data: {
        orderId, productId: p.id, name: p.name, article: p.article, brand: p.brand, unit: p.unit,
        qty: data.qty, price: await prices.product(p), discount: data.discount ?? client?.partsDiscount ?? 0,
        position: (last._max.position ?? -1) + 1,
      },
    });
  };
  return transaction ? save(transaction) : prisma.$transaction(save);
}

const pricedLineChanges = z.object({ price: kop.min(0).max(2147483647).optional(), discount: percent.optional() });
const workLineChanges = pricedLineChanges.extend({
  unitNormHours: decimal.min(0.01).max(999999.99).multipleOf(0.01),
  multiplicity: decimal.min(0.01).max(999999.99).multipleOf(0.01),
  executorId: optId,
});
const itemLineChanges = pricedLineChanges.extend({
  qty: decimal.min(0.001).max(999999999.999).multipleOf(0.001),
  note: z.string().trim().max(3000, "Примечание не длиннее 3000 символов").transform(value => value || null),
});

export async function updateWorkLine(companyId: string, orderId: string, lineId: string, input: unknown) {
  const data = workLineChanges.parse(input);
  return prisma.$transaction(async tx => {
    await lockEditableOrder(tx, companyId, orderId);
    const line = await tx.workOrderWork.findFirst({ where: { id: lineId, orderId } });
    if (!line) throw new UserError("Работа в заказ-наряде не найдена");
    if (data.executorId && data.executorId !== line.executorId) await ownAssignedEmployee(tx, companyId, data.executorId);
    const normHours = new Prisma.Decimal(data.unitNormHours).mul(data.multiplicity).toDecimalPlaces(2);
    if (normHours.lt(0.01) || normHours.gt(999999.99)) throw new UserError("Итоговая норма времени вне допустимого диапазона");
    return tx.workOrderWork.update({
      where: { id: line.id },
      data: { ...data, normHours, ...(data.discount !== undefined ? { discountSum: null } : {}) },
    });
  });
}

export async function updateItemLine(companyId: string, orderId: string, lineId: string, input: unknown) {
  const data = itemLineChanges.parse(input);
  return prisma.$transaction(async tx => {
    await lockEditableOrder(tx, companyId, orderId);
    const line = await tx.workOrderItem.findFirst({ where: { id: lineId, orderId } });
    if (!line) throw new UserError("Запчасть в заказ-наряде не найдена");
    return tx.workOrderItem.update({
      where: { id: line.id },
      data: { ...data, ...(data.discount !== undefined ? { discountSum: null } : {}) },
    });
  });
}

/**
 * Сводка заказ-наряда: себестоимость товаров, вознаграждения исполнителей и менеджера, прибыль.
 * Для проведённого наряда себестоимость берётся из списания, для черновика — по средней закупочной цене.
 * Товары, введённые вручную (не из номенклатуры), идут с нулевой себестоимостью.
 */
export async function orderSummary(companyId: string, orderId: string) {
  const o = await getOrder(companyId, orderId);
  let cost: number;
  if (o.status === "POSTED") {
    const r = await prisma.$queryRaw<{ sum: number | null }[]>`
      SELECT SUM(-qty * cost)::float8 AS sum FROM "StockMove" WHERE "companyId" = ${companyId} AND kind = 'ORDER' AND "docId" = ${orderId}`;
    cost = Math.round(r[0]?.sum ?? 0);
  } else {
    const ids = o.items.flatMap((i) => (i.productId ? [i.productId] : []));
    const costs = ids.length ? await averageCosts(prisma, companyId, ids) : new Map<string, number>();
    cost = o.items.reduce((s, i) => s + (i.productId ? Math.round(Number(i.qty) * (costs.get(i.productId) ?? 0)) : 0), 0);
  }
  const percents = new Map(
    (await prisma.work.findMany({ where: { id: { in: o.works.flatMap((w) => (w.workId ? [w.workId] : [])) } }, select: { id: true, executorPercent: true } })).map(
      (w) => [w.id, w],
    ),
  );
  const executors = o.works.reduce((s, w) => s + (w.executor ? executorReward({ ...w, work: percents.get(w.workId ?? "") }, w.executor).reward : 0), 0);
  const manager = o.manager ? managerReward(orderLines(o), cost, o.manager) : 0;
  const t = o.totals;
  return {
    cost,
    executors,
    manager,
    profit: t.total - cost - executors - manager,
    itemsToWorks: t.works ? Math.round((t.items / t.works) * 100) / 100 : null,
    manualItems: o.items.some((i) => !i.productId),
  };
}
