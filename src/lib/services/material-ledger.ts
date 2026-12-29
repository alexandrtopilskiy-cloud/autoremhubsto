import { Prisma, type StockMoveKind } from "@prisma/client";
import { prisma } from "../db";
import { UserError } from "../errors";

type Tx = Prisma.TransactionClient;
type Db = Tx | typeof prisma;
type Amount = { qty: Prisma.Decimal; value: Prisma.Decimal };
type Line = { productId: string; qty: Prisma.Decimal };
const zero = () => new Prisma.Decimal(0);
const empty = (): Amount => ({ qty: zero(), value: zero() });
const rounded = (n: Prisma.Decimal) => n.toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP);
export const movementValue = (m: { qty: Prisma.Decimal; cost: number; value: Prisma.Decimal | null }) =>
  m.value ?? rounded(m.qty.mul(m.cost));

/** Serializes all warehouse mutations within one tenant. Always take after the shared desktop fence. */
export async function lockMaterial(tx: Tx, companyId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended(${companyId}, 61123))`;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${companyId}, 61124))`;
}

export async function materialState(db: Db, companyId: string, ids?: string[], at?: Date) {
  const rows = await db.$queryRaw<{ productId: string; qty: Prisma.Decimal; value: Prisma.Decimal }[]>`
    SELECT "productId", SUM(qty) AS qty, SUM(COALESCE(value, ROUND(qty * cost))) AS value
    FROM "StockMove"
    WHERE "companyId" = ${companyId}
    ${ids ? Prisma.sql`AND "productId" IN (${Prisma.join(ids.length ? ids : [""])})` : Prisma.empty}
    ${at ? Prisma.sql`AND date < ${at}` : Prisma.empty}
    GROUP BY "productId"`;
  return new Map<string, Amount>(rows.map(r => [r.productId, r]));
}

export async function reservedQuantities(db: Db, companyId: string, ids?: string[], exceptRequestId?: string) {
  const rows = await db.$queryRaw<{ productId: string; qty: Prisma.Decimal }[]>`
    SELECT l."productId", SUM(l.qty) AS qty FROM "PartsRequestLine" l
    JOIN "PartsRequest" r ON r.id = l."requestId"
    JOIN "WorkOrder" o ON o.id = r."orderId"
    WHERE r."companyId" = ${companyId} AND o."companyId" = ${companyId}
      AND r.status = 'NEW' AND o.status = 'DRAFT'
    ${ids ? Prisma.sql`AND l."productId" IN (${Prisma.join(ids.length ? ids : [""])})` : Prisma.empty}
    ${exceptRequestId ? Prisma.sql`AND r.id <> ${exceptRequestId}` : Prisma.empty}
    GROUP BY l."productId"`;
  return new Map(rows.map(r => [r.productId, r.qty]));
}

export function aggregateLines(lines: Line[]) {
  const map = new Map<string, Prisma.Decimal>();
  for (const l of lines) {
    if (!l.qty.gt(0)) throw new UserError("Количество товара должно быть больше нуля");
    map.set(l.productId, (map.get(l.productId) ?? zero()).plus(l.qty));
  }
  return map;
}

export async function checkAvailable(tx: Tx, companyId: string, lines: Line[], exceptRequestId?: string) {
  const requested = aggregateLines(lines);
  const ids = [...requested.keys()];
  const [state, reserved, products] = await Promise.all([
    materialState(tx, companyId, ids),
    reservedQuantities(tx, companyId, ids, exceptRequestId),
    tx.product.findMany({ where: { companyId, id: { in: ids } }, select: { id: true, name: true } }),
  ]);
  const names = new Map(products.map(p => [p.id, p.name]));
  for (const [id, qty] of requested) {
    if (!names.has(id)) throw new UserError("Товар не найден в номенклатуре СТО");
    const balance = state.get(id)?.qty ?? zero();
    const available = balance.minus(reserved.get(id) ?? zero());
    if (available.lessThan(qty)) throw new UserError(
      `«${names.get(id)}»: на складе ${balance.toString()}, доступно ${available.toString()}, требуется ${qty.toString()}. Оформите приход или освободите резерв.`,
    );
  }
  return state;
}

/** Integer kopecks, with the final withdrawal consuming the entire exact residual value. */
export function allocateValue(state: Amount, qty: Prisma.Decimal) {
  if (qty.isZero()) return zero();
  if (state.qty.lessThan(qty) || state.qty.lte(0) || state.value.lt(0))
    throw new UserError("Некорректный остаток или стоимость товара. Проверьте материальный регистр.");
  return qty.equals(state.qty) ? state.value : rounded(state.value.mul(qty).div(state.qty));
}

export function unitCost(qty: Prisma.Decimal, value: Prisma.Decimal) {
  return qty.isZero() ? 0 : rounded(value.div(qty)).toNumber();
}

export async function consumeMaterial(tx: Tx, companyId: string, kind: StockMoveKind, docId: string, date: Date, lines: Line[], exceptRequestId?: string) {
  if (!lines.length) return;
  const state = await checkAvailable(tx, companyId, lines, exceptRequestId);
  const data = [...aggregateLines(lines)].map(([productId, qty]) => {
    const balance = state.get(productId) ?? empty();
    const value = allocateValue(balance, qty);
    return { companyId, productId, kind, docId, date, qty: qty.negated(), value: value.negated(), cost: unitCost(qty, value) };
  });
  await tx.stockMove.createMany({ data });
}

/** Outstanding goods assigned to an order. ISSUE removes warehouse stock, RETURN and
 * PRODUCTION_CLOSE release that holding. No sale/expense is recognized before ORDER. */
export async function productionState(db: Db, companyId: string, orderId?: string, at?: Date) {
  const rows = await db.$queryRaw<{ docId: string; productId: string; qty: Prisma.Decimal; value: Prisma.Decimal }[]>`
    SELECT "docId", "productId", -SUM(qty) AS qty, -SUM(COALESCE(value, ROUND(qty * cost))) AS value
    FROM "StockMove"
    WHERE "companyId" = ${companyId} AND kind IN ('ISSUE', 'RETURN', 'PRODUCTION_CLOSE')
    ${orderId ? Prisma.sql`AND "docId" = ${orderId}` : Prisma.empty}
    ${at ? Prisma.sql`AND date < ${at}` : Prisma.empty}
    GROUP BY "docId", "productId"
    HAVING SUM(qty) <> 0 OR SUM(COALESCE(value, ROUND(qty * cost))) <> 0`;
  return rows;
}

/** To preserve historical valuation, ordinary cancellation cannot remove an earlier movement
 * if another document has subsequently moved that product. */
export async function removeMaterialMoves(tx: Tx, companyId: string, docId: string, kinds: StockMoveKind[]) {
  await lockMaterial(tx, companyId);
  const moves = await tx.stockMove.findMany({ where: { companyId, docId, kind: { in: kinds } } });
  for (const m of moves) {
    const later = await tx.stockMove.findFirst({
      where: { companyId, productId: m.productId, date: { gte: m.date }, NOT: { docId, kind: { in: kinds } } },
      select: { id: true },
    });
    if (later) throw new UserError("Нельзя отменить проведение: по товару есть последующие движения. Отмените их в обратном порядке.");
  }
  await tx.stockMove.deleteMany({ where: { companyId, docId, kind: { in: kinds } } });
  const ids = [...new Set(moves.map(m => m.productId))];
  const [state, reserves] = await Promise.all([materialState(tx, companyId, ids), reservedQuantities(tx, companyId, ids)]);
  for (const id of ids) {
    const after = state.get(id) ?? empty();
    if (after.qty.lt(reserves.get(id) ?? 0) || after.value.lt(0) || (after.qty.isZero() && !after.value.isZero()))
      throw new UserError("Отмена проведения нарушает складской остаток, стоимость или действующий резерв");
  }
}
