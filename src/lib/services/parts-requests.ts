import { z } from "zod";
import { Prisma, type PartsRequestStatus } from "@prisma/client";
import { prisma } from "../db";
import { nextNumber } from "../counters";
import { NotFoundError, UserError } from "../errors";
import { lockEditableOrder } from "./orders";
import { allocateValue, checkAvailable, consumeMaterial, lockMaterial, productionState, unitCost } from "./material-ledger";

export const REQUEST_STATUSES: { value: PartsRequestStatus; label: string }[] = [
  { value: "NEW", label: "Ждёт выдачи" },
  { value: "ISSUED", label: "Выдано" },
  { value: "CANCELLED", label: "Отклонено" },
];
export const requestStatusLabel = (s: PartsRequestStatus) => REQUEST_STATUSES.find((x) => x.value === s)?.label ?? s;

export const requestLineSchema = z.object({
  productId: z.string().min(1, "Выберите товар"),
  qty: z.coerce.number().positive("Количество больше нуля").refine(v => v === Math.round(v * 1000) / 1000, "До трёх знаков после запятой").default(1),
});

/**
 * Мастер запрашивает товар под заказ-наряд. Строки копятся в одном открытом требовании по наряду,
 * пока кладовщик его не выдаст или не отклонит.
 */
export async function requestPart(companyId: string, orderId: string, userId: string | null, input: unknown) {
  const d = requestLineSchema.parse(input);
  return prisma.$transaction(async (tx) => {
    await lockEditableOrder(tx, companyId, orderId);
    await lockMaterial(tx, companyId);
    if (!(await tx.product.findFirst({ where: { id: d.productId, companyId } }))) throw new NotFoundError("Товар");
    await checkAvailable(tx, companyId, [{ productId: d.productId, qty: new Prisma.Decimal(d.qty) }]);
    const req =
      (await tx.partsRequest.findFirst({ where: { companyId, orderId, status: "NEW" } })) ??
      (await tx.partsRequest.create({
        data: { companyId, orderId, requestedById: userId, number: await nextNumber(tx, companyId, "partsRequest") },
      }));
    const same = await tx.partsRequestLine.findFirst({ where: { requestId: req.id, productId: d.productId } });
    if (same) await tx.partsRequestLine.update({ where: { id: same.id }, data: { qty: new Prisma.Decimal(same.qty).plus(d.qty) } });
    else await tx.partsRequestLine.create({ data: { requestId: req.id, productId: d.productId, qty: d.qty } });
    return req;
  });
}

async function openRequest(tx: Prisma.TransactionClient, companyId: string, id: string) {
  const found = await tx.partsRequest.findFirst({ where: { id, companyId } });
  if (!found) throw new NotFoundError("Требование");
  await lockEditableOrder(tx, companyId, found.orderId);
  await lockMaterial(tx, companyId);
  const r = await tx.partsRequest.findFirst({ where: { id, companyId } });
  if (!r) throw new NotFoundError("Требование");
  if (r.status !== "NEW") throw new UserError("Требование уже обработано");
  return r;
}

export async function removeRequestLine(companyId: string, id: string, lineId: string) {
  return prisma.$transaction(async (tx) => {
    await openRequest(tx, companyId, id);
    await tx.partsRequestLine.deleteMany({ where: { id: lineId, requestId: id } });
    if ((await tx.partsRequestLine.count({ where: { requestId: id } })) === 0) await tx.partsRequest.delete({ where: { id } });
  });
}

const include = {
  lines: { include: { product: true } },
  requestedBy: { select: { name: true } },
  order: { select: { id: true, number: true, numberPrefix: true, status: true, client: { select: { name: true } }, vehicle: true } },
} satisfies Prisma.PartsRequestInclude;

export function listPartsRequests(companyId: string, status?: PartsRequestStatus) {
  return prisma.partsRequest.findMany({
    where: { companyId, ...(status ? { status } : {}) },
    include,
    orderBy: { number: "desc" },
    take: 200,
  });
}

export function orderPartsRequests(companyId: string, orderId: string) {
  return prisma.partsRequest.findMany({ where: { companyId, orderId }, include, orderBy: { number: "asc" } });
}

/** Выдача: склад уменьшается, стоимость переносится в производство. Расход признаётся при проведении наряда. */
export async function issueRequest(companyId: string, id: string) {
  return prisma.$transaction(async (tx) => {
    const r = await openRequest(tx, companyId, id);
    const o = await lockEditableOrder(tx, companyId, r.orderId);
    const client = await tx.client.findUniqueOrThrow({ where: { id: o.clientId } });
    const lines = await tx.partsRequestLine.findMany({ where: { requestId: id }, include: { product: true } });
    if (!lines.length) throw new UserError("Требование не содержит товаров");
    const date = new Date();
    await consumeMaterial(tx, companyId, "ISSUE", o.id, date, lines, r.id);
    let position = await tx.workOrderItem.count({ where: { orderId: o.id } });
    for (const l of lines) {
      const item = await tx.workOrderItem.create({
        data: {
          orderId: o.id,
          productId: l.productId,
          name: l.product.name,
          article: l.product.article,
          qty: l.qty,
          price: l.product.price,
          discount: client.discount,
          managerId: o.managerId,
          position: position++,
        },
      });
      await tx.partsRequestLine.update({ where: { id: l.id }, data: { issuedItemId: item.id } });
    }
    return tx.partsRequest.update({ where: { id }, data: { status: "ISSUED", issuedAt: date } });
  });
}

export async function cancelRequest(companyId: string, id: string) {
  return prisma.$transaction(async (tx) => {
    await openRequest(tx, companyId, id);
    return tx.partsRequest.update({ where: { id }, data: { status: "CANCELLED" } });
  });
}

/** Return a physically unused quantity before closing the order. The original issue remains auditable. */
export async function returnIssuedPart(companyId: string, requestId: string, lineId: string, input: unknown) {
  const qty = new Prisma.Decimal(z.coerce.number().positive("Количество больше нуля").refine(v => v === Math.round(v * 1000) / 1000, "До трёх знаков после запятой").parse(input));
  return prisma.$transaction(async tx => {
    const req = await tx.partsRequest.findFirst({ where: { id: requestId, companyId, status: "ISSUED" } });
    if (!req) throw new NotFoundError("Выданное требование");
    await lockEditableOrder(tx, companyId, req.orderId);
    await lockMaterial(tx, companyId);
    const line = await tx.partsRequestLine.findFirst({ where: { id: lineId, requestId } });
    if (!line || !line.issuedItemId) throw new UserError("Выдача не отражена в материальном регистре");
    const remaining = line.qty.minus(line.returnedQty);
    if (qty.gt(remaining)) throw new UserError("Возврат больше выданного количества");
    const held = (await productionState(tx, companyId, req.orderId)).find(h => h.productId === line.productId);
    if (!held) throw new UserError("Нет остатка товара в производстве");
    const value = allocateValue(held, qty);
    const item = await tx.workOrderItem.findFirst({ where: { orderId: req.orderId, id: line.issuedItemId, productId: line.productId } });
    if (item) {
      // If the manager has already reduced the item, do not subtract the same return twice.
      const next = item.qty.gte(remaining) ? item.qty.minus(qty) : Prisma.Decimal.min(item.qty, remaining.minus(qty));
      if (next.isZero()) await tx.workOrderItem.delete({ where: { id: item.id } });
      else if (!next.equals(item.qty)) await tx.workOrderItem.update({ where: { id: item.id }, data: { qty: next } });
    }
    await tx.stockMove.create({ data: { companyId, docId: req.orderId, productId: line.productId,
      kind: "RETURN", qty, value, cost: unitCost(qty, value), date: new Date() } });
    return tx.partsRequestLine.update({ where: { id: line.id }, data: { returnedQty: line.returnedQty.plus(qty) } });
  });
}
