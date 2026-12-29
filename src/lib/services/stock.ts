import { z } from "zod";
import { Prisma } from "@prisma/client";
import { prisma } from "../db";
import { nextNumber } from "../counters";
import { NotFoundError, UserError } from "../errors";
import { createProduct, productFilter } from "./catalog";
import { RECEIPT_PAYMENT } from "../cash-operation-names";
import { allocateValue, aggregateLines, checkAvailable, lockMaterial, materialState, movementValue, productionState, removeMaterialMoves, reservedQuantities, unitCost } from "./material-ledger";

type Tx = Prisma.TransactionClient;

const opt = z
  .string()
  .trim()
  .optional()
  .transform((v) => (v ? v : null));

// --- поставщики ---

export const supplierSchema = z.object({
  name: z.string().trim().min(1, "Укажите название поставщика"),
  inn: opt,
  phone: opt,
  comment: opt,
});

export function listSuppliers(companyId: string) {
  return prisma.supplier.findMany({ where: { companyId }, orderBy: { name: "asc" } });
}

export async function createSupplier(companyId: string, input: unknown) {
  return prisma.supplier.create({ data: { ...supplierSchema.parse(input), companyId } });
}

export async function updateSupplier(companyId: string, id: string, input: unknown) {
  if (!(await prisma.supplier.findFirst({ where: { id, companyId } }))) throw new NotFoundError("Поставщик");
  return prisma.supplier.update({ where: { id }, data: supplierSchema.parse(input) });
}

/** Поставщик с последними приходами и заказами — для панели просмотра и карточки. */
export async function supplierPreview(companyId: string, id: string) {
  const p = await prisma.supplier.findFirst({ where: { id, companyId } });
  if (!p) return null;
  const [receipts, orders] = await Promise.all([
    prisma.receipt.findMany({ where: { companyId, supplierId: id }, include: { lines: true }, orderBy: { number: "desc" }, take: 10 }),
    prisma.supplierOrder.findMany({ where: { companyId, supplierId: id }, orderBy: { number: "desc" }, take: 10 }),
  ]);
  return { ...p, receipts: receipts.map((r) => ({ ...r, total: receiptTotal(r.lines) })), orders };
}

// --- приходные накладные ---

export const receiptHeaderSchema = z.object({
  supplierId: z
    .string()
    .optional()
    .transform((v) => (v ? v : null)),
  supplierDoc: opt,
  comment: opt,
});

export const receiptLineSchema = z.object({
  productId: z.string().min(1, "Выберите товар"),
  qty: z.coerce.number().positive("Количество больше нуля").max(999999999.999).refine(v => v === Math.round(v * 1000) / 1000, "Количество до трёх знаков после запятой"),
  cost: z.coerce.number().int().min(0, "Цена не может быть отрицательной").max(2147483647),
});

async function checkSupplier(tx: Tx, companyId: string, supplierId: string | null) {
  if (supplierId && !(await tx.supplier.findFirst({ where: { id: supplierId, companyId } })))
    throw new NotFoundError("Поставщик");
}

async function ownReceipt(tx: Tx | typeof prisma, companyId: string, id: string) {
  const r = await tx.receipt.findFirst({ where: { id, companyId } });
  if (!r) throw new NotFoundError("Приходная накладная");
  return r;
}

export async function lockReceipt(tx: Tx, companyId: string, id: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended(${companyId}, 61123))`;
  await tx.$queryRaw`SELECT id FROM "Receipt" WHERE id = ${id} AND "companyId" = ${companyId} FOR NO KEY UPDATE`;
  return ownReceipt(tx, companyId, id);
}

async function draftReceipt(tx: Tx, companyId: string, id: string) {
  const r = await lockReceipt(tx, companyId, id);
  if (r.status === "POSTED") throw new UserError("Накладная проведена. Сначала отмените проведение.");
  return r;
}

export async function createReceipt(companyId: string, input: unknown) {
  const data = receiptHeaderSchema.parse(input);
  return prisma.$transaction(async (tx) => {
    await checkSupplier(tx, companyId, data.supplierId);
    const number = await nextNumber(tx, companyId, "receipt");
    return tx.receipt.create({ data: { ...data, companyId, number } });
  });
}

export async function updateReceipt(companyId: string, id: string, input: unknown) {
  const data = receiptHeaderSchema.parse(input);
  return prisma.$transaction(async (tx) => {
    const existing = await draftReceipt(tx, companyId, id);
    if (existing.supplierId !== data.supplierId && await tx.cashOperation.count({ where: { companyId, receiptId: id } })) {
      throw new UserError("Поставщика нельзя изменить после оплаты прихода");
    }
    await checkSupplier(tx, companyId, data.supplierId);
    return tx.receipt.update({ where: { id }, data });
  });
}

export const receiptLineSum = (l: { qty: Prisma.Decimal | number; cost: number; sum?: number | null }) => l.sum ?? new Prisma.Decimal(l.qty).mul(l.cost).toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP).toNumber();

export function receiptTotal(lines: { qty: Prisma.Decimal | number; cost: number; sum?: number | null }[]) {
  return lines.reduce((s, l) => s + receiptLineSum(l), 0);
}

export async function getReceipt(companyId: string, id: string) {
  await ownReceipt(prisma, companyId, id);
  const r = await prisma.receipt.findUniqueOrThrow({
    where: { id },
    include: {
      supplier: true,
      lines: { orderBy: { position: "asc" }, include: { product: true } },
      payments: { orderBy: { date: "asc" }, include: { cashbox: true } },
    },
  });
  const total = receiptTotal(r.lines);
  // оплаты поставщику — расход денег, поэтому суммы отрицательные
  const paid = -r.payments.reduce((sum, p) => sum + p.amount, 0);
  return { ...r, total, paid, due: total - paid };
}

export async function addReceiptPayment(companyId: string, id: string, input: unknown) {
  const d = z.object({
    cashboxId: z.string().min(1, "Выберите кассу или счёт"),
    amount: z.number().int().positive("Сумма должна быть больше нуля").max(2147483647),
    comment: opt,
  }).parse(input);
  return prisma.$transaction(async (tx) => {
    const receipt = await lockReceipt(tx, companyId, id);
    if (!receipt.supplierId) throw new UserError("Укажите поставщика в приходе перед оплатой");
    const cashbox = await tx.cashbox.findFirst({ where: { id: d.cashboxId, companyId, hidden: false } });
    if (!cashbox) throw new UserError("Выбранная касса или счёт недоступны");
    return tx.cashOperation.create({ data: {
      companyId, receiptId: id, supplierId: receipt.supplierId, cashboxId: cashbox.id,
      amount: -d.amount, category: RECEIPT_PAYMENT, comment: d.comment,
    } });
  });
}

const importedLine = receiptLineSchema.omit({ productId: true }).extend({
  article: z.string().trim(),
  brand: z.string().trim(),
  name: z.string().trim().min(1, "В позиции поставщика отсутствует наименование"),
  qty: z.coerce.number().positive("Количество больше нуля").max(999999999.999)
    .refine((qty) => qty === Math.round(qty * 1000) / 1000, "Количество должно содержать до трёх знаков после запятой"),
  cost: z.number().int().min(0).max(2147483647),
});

/** API поставщиков создают обычный черновик прихода. Движения записываются при проведении. */
export async function createImportedReceipt(companyId: string, supplierName: string, supplierDoc: string, input: unknown) {
  const parts = z.array(importedLine).min(1, "Не выбрано ни одной позиции").parse(input);
  const total = receiptTotal(parts);
  if (!Number.isSafeInteger(total) || total > 2147483647) throw new UserError("Сумма прихода превышает допустимую");
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended(${companyId}, 61123))`;
    const number = await nextNumber(tx, companyId, "receipt");
    const supplier = await tx.supplier.findFirst({
      where: { companyId, name: { equals: supplierName, mode: "insensitive" } }, orderBy: { id: "asc" },
    }) ?? await tx.supplier.create({ data: { companyId, name: supplierName } });
    const lines: { productId: string; qty: number; cost: number; position: number }[] = [];
    for (const { article, brand, name, qty, cost } of parts) {
      const match = await tx.product.findFirst({
        where: {
          companyId,
          AND: [
            article ? { article: { equals: article, mode: "insensitive" } }
              : { name: { equals: name, mode: "insensitive" }, OR: [{ article: null }, { article: "" }] },
            brand ? { brand: { equals: brand, mode: "insensitive" } } : { OR: [{ brand: null }, { brand: "" }] },
          ],
        },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      });
      const product = match ?? await createProduct(companyId, { article, brand, name, unit: "шт", price: cost }, tx);
      lines.push({ productId: product.id, qty, cost, position: lines.length });
    }
    return tx.receipt.create({
      data: { companyId, number, supplierId: supplier.id, supplierDoc, total, lines: { create: lines } },
    });
  });
}

export async function addReceiptLine(companyId: string, receiptId: string, input: unknown) {
  const data = receiptLineSchema.parse(input);
  return prisma.$transaction(async (tx) => {
    await draftReceipt(tx, companyId, receiptId);
    if (!(await tx.product.findFirst({ where: { id: data.productId, companyId } }))) throw new NotFoundError("Товар");
    const position = await tx.receiptLine.count({ where: { receiptId } });
    return tx.receiptLine.create({ data: { ...data, receiptId, position } });
  });
}

export async function removeReceiptLine(companyId: string, receiptId: string, lineId: string) {
  return prisma.$transaction(async (tx) => {
    await draftReceipt(tx, companyId, receiptId);
    await tx.receiptLine.deleteMany({ where: { id: lineId, receiptId } });
  });
}

export async function postReceipt(companyId: string, id: string) {
  return prisma.$transaction(async (tx) => {
    await draftReceipt(tx, companyId, id);
    const lines = await tx.receiptLine.findMany({ where: { receiptId: id } });
    if (lines.length === 0) throw new UserError("Добавьте хотя бы один товар");
    await lockMaterial(tx, companyId);
    const date = new Date();
    await tx.stockMove.createMany({
      data: lines.map((l) => ({
        companyId,
        productId: l.productId,
        qty: l.qty,
        cost: l.cost,
        value: receiptLineSum(l),
        kind: "RECEIPT" as const,
        docId: id,
        date,
      })),
    });
    return tx.receipt.update({ where: { id }, data: { status: "POSTED", date } });
  });
}

export async function unpostReceipt(companyId: string, id: string) {
  return prisma.$transaction(async (tx) => {
    const r = await lockReceipt(tx, companyId, id);
    if (r.status !== "POSTED") return r;
    await removeMaterialMoves(tx, companyId, id, ["RECEIPT"]);
    return tx.receipt.update({ where: { id }, data: { status: "DRAFT" } });
  });
}

// --- остатки ---

/** Средневзвешенная стоимость именно оставшегося товара, коп. */
export async function averageCosts(db: Tx | typeof prisma, companyId: string, productIds?: string[]) {
  const state = await materialState(db, companyId, productIds);
  return new Map([...state].map(([id, r]) => [id, unitCost(r.qty, r.value)]));
}

/** Остатки товаров; deficit — только товары с остатком ниже минимального. */
export async function stockBalances(companyId: string, q?: string, opts: { groupId?: string; deficit?: boolean; all?: boolean; article?: string; brand?: string; nonzero?: boolean } = {}) {
  const products = await prisma.product.findMany({
    where: {
      companyId,
      ...productFilter(q, opts.groupId),
      ...(opts.deficit ? { minQty: { not: null } } : {}),
      ...(opts.article ? { article: { contains: opts.article, mode: "insensitive" } } : {}),
      ...(opts.brand ? { brand: { contains: opts.brand, mode: "insensitive" } } : {}),
      ...(opts.nonzero ? { stockMoves: { some: { companyId } } } : {}),
    },
    include: { group: true },
    orderBy: [{ name: "asc" }, { id: "asc" }],
    take: opts.deficit || opts.nonzero || opts.all ? undefined : 500,
  });
  const ids = products.map((p) => p.id);
  const productIds = ids.length > 500 ? undefined : ids;
  const [state, reserves] = await Promise.all([
    materialState(prisma, companyId, productIds),
    reservedQuantities(prisma, companyId, productIds),
  ]);
  const rows = products.map((p) => {
    const balance = state.get(p.id);
    const q = Number(balance?.qty ?? 0);
    const cost = balance ? unitCost(balance.qty, balance.value) : 0;
    const reserved = Number(reserves.get(p.id) ?? 0);
    const available = Math.round((q - reserved) * 1000) / 1000;
    const minQty = p.minQty === null ? null : Number(p.minQty);
    // сколько докупить до минимального остатка
    const shortage = minQty !== null && available < minQty ? Math.round((minQty - available) * 1000) / 1000 : 0;
    return { ...p, minQty, qty: q, reserved, available, cost, value: Number(balance?.value ?? 0), shortage };
  });
  return rows.filter((r) => (!opts.deficit || r.shortage > 0) && (!opts.nonzero || r.qty !== 0 || r.value !== 0 || r.reserved !== 0));
}

const MOVE_KINDS = { RECEIPT: "Приход", ORDER: "Заказ-наряд", SALE: "Продажа", WRITE_OFF: "Списание", INVENTORY: "Инвентаризация", ISSUE: "Выдача в производство", RETURN: "Возврат из производства", PRODUCTION_CLOSE: "Закрытие выдачи" } as const;
export const moveKindLabel = (k: keyof typeof MOVE_KINDS) => MOVE_KINDS[k];

/** Товар для панели просмотра и карточки: остаток, средняя закупка и последние движения по складу. */
export async function productPreview(companyId: string, id: string) {
  const p = await prisma.product.findFirst({ where: { id, companyId }, include: { group: true } });
  if (!p) return null;
  const [sum, costs, moves] = await Promise.all([
    prisma.stockMove.aggregate({ where: { companyId, productId: id }, _sum: { qty: true } }),
    averageCosts(prisma, companyId, [id]),
    prisma.stockMove.findMany({ where: { companyId, productId: id }, orderBy: { date: "desc" }, take: 10 }),
  ]);
  return { ...p, qty: Number(sum._sum.qty ?? 0), cost: costs.get(id) ?? 0, moves };
}

/** Стоимость списаний и средняя цена каждой запчасти внутри проведённого наряда. */
export async function orderStockCosts(companyId: string, orderIds: string[]) {
  const orders = new Map<string, { total: number; unitCosts: Map<string, number> }>();
  if (!orderIds.length) return orders;
  const rows = await prisma.stockMove.findMany({
    where: { companyId, kind: "ORDER", docId: { in: orderIds } },
  });
  const quantities = new Map<string, number>();
  for (const m of rows) {
    const { docId, productId } = m;
    const qty = -Number(m.qty);
    const value = -Number(movementValue(m));
    const entry = orders.get(docId) ?? { total: 0, unitCosts: new Map<string, number>() };
    entry.total += value;
    entry.unitCosts.set(productId, (entry.unitCosts.get(productId) ?? 0) + value);
    orders.set(docId, entry);
    const key = `${docId}/${productId}`;
    quantities.set(key, (quantities.get(key) ?? 0) + qty);
  }
  for (const [docId, entry] of orders) {
    entry.total = Math.round(entry.total);
    for (const [productId, value] of entry.unitCosts) {
      const qty = quantities.get(`${docId}/${productId}`) ?? 0;
      entry.unitCosts.set(productId, qty > 0 ? value / qty : 0);
    }
  }
  return orders;
}

/** Списание товаров заказ-наряда со склада. Вызывается при проведении. */
export async function writeOffOrder(tx: Tx, companyId: string, orderId: string, _date: Date) {
  await lockMaterial(tx, companyId);
  if (await tx.partsRequest.count({ where: { companyId, orderId, status: "NEW" } }))
    throw new UserError("Сначала выдайте или отклоните открытые требования на запчасти");
  const items = await tx.workOrderItem.findMany({ where: { orderId, productId: { not: null } } });
  const requested = aggregateLines(items.map(i => ({ productId: i.productId!, qty: i.qty })));
  const holding = await productionState(tx, companyId, orderId);
  for (const h of holding) {
    if (h.qty.lt(0) || h.value.lt(0) || (requested.get(h.productId) ?? new Prisma.Decimal(0)).lessThan(h.qty))
      throw new UserError("Верните лишние выданные запчасти на склад перед проведением заказ-наряда");
  }
  const byProduct = new Map(holding.map(h => [h.productId, h]));
  const direct = [...requested].flatMap(([productId, qty]) => {
    const needed = qty.minus(byProduct.get(productId)?.qty ?? 0);
    return needed.gt(0) ? [{ productId, qty: needed }] : [];
  });
  const state = await checkAvailable(tx, companyId, direct);
  // Posting time belongs to the material ledger; the business order retains its actual closedAt.
  const postedAt = new Date();
  const data: Prisma.StockMoveCreateManyInput[] = [];
  for (const [productId, qty] of requested) {
    const h = byProduct.get(productId);
    const heldQty = h?.qty ?? new Prisma.Decimal(0);
    const heldValue = h?.value ?? new Prisma.Decimal(0);
    const needed = qty.minus(heldQty);
    const cost = needed.gt(0) ? allocateValue(state.get(productId)!, needed) : new Prisma.Decimal(0);
    const value = cost.plus(heldValue);
    if (heldQty.gt(0)) data.push({ companyId, productId, docId: orderId, date: postedAt,
      kind: "PRODUCTION_CLOSE", qty: heldQty, value: heldValue, cost: unitCost(heldQty, heldValue) });
    data.push({ companyId, productId, docId: orderId, date: postedAt,
      kind: "ORDER", qty: qty.negated(), value: value.negated(), cost: unitCost(qty, value) });
  }
  if (data.length) await tx.stockMove.createMany({ data });
}

export async function returnOrderToStock(tx: Tx, companyId: string, orderId: string) {
  await removeMaterialMoves(tx, companyId, orderId, ["ORDER", "PRODUCTION_CLOSE"]);
}
