import type { LineKind, Prisma, RecommendationLine } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../db";
import { NotFoundError, UserError } from "../errors";
import { addDays, isDateStr, localToUtc } from "../time";
import { ownVehicle } from "../tenant";
import { createOrderInTransaction, lockEditableOrder } from "./orders";

type Tx = Prisma.TransactionClient;
type NewLine = Omit<Prisma.RecommendationLineCreateManyInput, "documentId" | "position">;
type TargetOrder = { vehicleId: string | null; managerId: string | null };

const orderedLines = { orderBy: [{ position: "asc" }, { id: "asc" }] } satisfies Prisma.RecommendationDocument$linesArgs;

const lineInput = z.object({
  kind: z.enum(["WORK", "ITEM"]),
  name: z.string().trim().min(1, "Укажите наименование"),
  qty: z.coerce.number().positive("Количество должно быть больше нуля").max(999_999.99),
  price: z.coerce.number().int().min(0).max(2_147_483_647).default(0),
  article: z.string().trim().optional().transform((value) => value || null),
  comment: z.string().trim().optional().transform((value) => value || null),
});

const lineIdsSchema = z.array(z.string().min(1)).min(1, "Выберите хотя бы одну строку");
const orderTargetSchema = z.string().min(1, "Выберите заказ-наряд").nullable();
const selectionSchema = z.object({
  kind: z.enum(["WORK", "ITEM"]),
  operation: z.enum(["REMOVE", "COPY", "MOVE"]),
  ids: lineIdsSchema,
});
export type RecommendationOperation = z.infer<typeof selectionSchema>["operation"];

export async function vehicleRecommendations(companyId: string, vehicleId: string | null) {
  if (!vehicleId) return null;
  return prisma.recommendationDocument.findFirst({ where: { companyId, vehicleId }, include: { lines: orderedLines } });
}

export function recommendationDocument(companyId: string, id: string) {
  return prisma.recommendationDocument.findFirst({
    where: { companyId, id },
    include: { vehicle: true, manager: { select: { name: true } }, lines: orderedLines },
  });
}

export async function recommendationOrderChoices(companyId: string, documentId: string) {
  const document = await prisma.recommendationDocument.findFirst({
    where: { id: documentId, companyId },
    select: { vehicleId: true },
  });
  if (!document) throw new NotFoundError("Рекомендация");
  return prisma.workOrder.findMany({
    where: { companyId, vehicleId: document.vehicleId, status: "DRAFT" },
    select: {
      id: true, number: true, numberPrefix: true, acceptedAt: true, status: true, reason: true,
      appointments: { select: { startAt: true, endAt: true, stage: true } },
    },
    orderBy: [{ acceptedAt: "desc" }, { number: "desc" }, { id: "asc" }],
  });
}

export function listRecommendationDocuments(companyId: string, f: {
  q?: string; from?: string; to?: string; managerId?: string; state?: string; offset?: number;
} = {}) {
  const offset = f.offset ?? 0;
  const tokens = f.q?.trim().split(/\s+/).filter(Boolean).slice(0, 12) ?? [];
  return prisma.recommendationDocument.findMany({
    where: {
      companyId,
      ...(f.managerId ? { managerId: f.managerId === "none" ? null : f.managerId } : {}),
      ...(f.state === "present" ? { lines: { some: {} } } : f.state === "empty" ? { lines: { none: {} } } : {}),
      updatedAt: {
        gte: isDateStr(f.from) ? localToUtc(f.from, "00:00", offset) : undefined,
        lt: isDateStr(f.to) ? localToUtc(addDays(f.to, 1), "00:00", offset) : undefined,
      },
      AND: tokens.map((token) => {
        const match = { contains: token, mode: "insensitive" as const };
        return { OR: [
          { vehicle: { make: match } }, { vehicle: { model: match } },
          { vehicle: { plate: match } }, { vehicle: { vin: match } },
          { vehicle: { client: { name: match } } },
          { lines: { some: { OR: [{ name: match }, { article: match }] } } },
        ] };
      }),
    },
    include: {
      vehicle: { include: { client: { select: { name: true } } } },
      manager: { select: { id: true, name: true } },
      lines: { select: { kind: true } },
    },
    orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
  });
}

function vehicleIdFor(order: TargetOrder) {
  if (!order.vehicleId) throw new UserError("Выберите автомобиль в заказ-наряде");
  return order.vehicleId;
}

async function orderDocument(tx: Tx, companyId: string, order: TargetOrder) {
  const vehicleId = vehicleIdFor(order);
  return tx.recommendationDocument.upsert({
    where: { vehicleId, companyId },
    create: { companyId, vehicleId, managerId: order.managerId },
    update: { updatedAt: new Date(), ...(order.managerId ? { managerId: order.managerId } : {}) },
  });
}

async function lockDocument(tx: Tx, companyId: string, id: string, vehicleId?: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended(${companyId}, 61123))`;
  const rows = await tx.$queryRaw<{ id: string; vehicleId: string }[]>`
    SELECT id, "vehicleId" FROM "RecommendationDocument" WHERE id = ${id} AND "companyId" = ${companyId} FOR NO KEY UPDATE
  `;
  const document = rows[0];
  if (!document) throw new NotFoundError("Документ рекомендаций");
  if (vehicleId && document.vehicleId !== vehicleId) throw new UserError("Рекомендации относятся к другому автомобилю");
  return document;
}

async function selectedLines(tx: Tx, documentId: string, ids: string[], kind?: LineKind) {
  const where = { documentId, kind, id: { in: ids } };
  const lines = await tx.recommendationLine.findMany({ where, ...orderedLines });
  if (lines.length !== ids.length) throw new NotFoundError("Строка рекомендаций");
  return { where, lines };
}

async function appendLines(tx: Tx, documentId: string, kind: LineKind, lines: NewLine[]) {
  const { _max } = await tx.recommendationLine.aggregate({ where: { documentId, kind }, _max: { position: true } });
  return tx.recommendationLine.createManyAndReturn({
    data: lines.map((line, index) => ({
      documentId, position: (_max.position ?? -1) + index + 1,
      kind: line.kind, name: line.name, qty: line.qty, price: line.price, discount: line.discount, discountSum: line.discountSum,
      workId: line.workId, unitNormHours: line.unitNormHours, multiplicity: line.multiplicity, executorPercent: line.executorPercent,
      productId: line.productId, article: line.article, brand: line.brand, unit: line.unit, cost: line.cost, comment: line.comment,
    })),
  });
}

export async function appendOrderRecommendations(tx: Tx, companyId: string, order: TargetOrder, kind: LineKind, lines: NewLine[]) {
  const document = await orderDocument(tx, companyId, order);
  return appendLines(tx, document.id, kind, lines);
}

export async function addRecommendationLine(companyId: string, input: unknown, target: { documentId: string } | { orderId: string }) {
  const data = lineInput.parse(input);
  const qty = data.kind === "WORK" ? Math.round(data.qty * 100) / 100 : Math.round(data.qty * 1000) / 1000;
  if (qty <= 0) throw new UserError("Количество должно быть больше нуля");
  const line = { ...data, qty, article: data.kind === "ITEM" ? data.article : null };
  return prisma.$transaction(async (tx) => {
    if ("orderId" in target) {
      const order = await lockEditableOrder(tx, companyId, target.orderId);
      const [result] = await appendOrderRecommendations(tx, companyId, order, line.kind, [line]);
      return result;
    }
    const { id: documentId } = await lockDocument(tx, companyId, target.documentId);
    const [result] = await appendLines(tx, documentId, line.kind, [line]);
    await tx.recommendationDocument.update({ where: { id: documentId }, data: { updatedAt: new Date() } });
    return result;
  });
}

export async function changeRecommendationLines(
  companyId: string, target: { documentId: string; orderId?: string }, kind: LineKind, operation: RecommendationOperation, ids: string[],
) {
  const data = selectionSchema.parse({ kind, operation, ids });
  const uniqueIds = [...new Set(data.ids)];
  return prisma.$transaction(async (tx) => {
    const order = target.orderId ? await lockEditableOrder(tx, companyId, target.orderId) : null;
    if (data.operation === "MOVE" && !order) throw new UserError("Выберите заказ-наряд");
    const { id: documentId } = await lockDocument(tx, companyId, target.documentId, order ? vehicleIdFor(order) : undefined);
    const { where, lines } = await selectedLines(tx, documentId, uniqueIds, data.kind);

    if (data.operation === "COPY") {
      await appendLines(tx, documentId, data.kind, lines);
    } else {
      if (data.operation === "MOVE" && order) await insertInOrder(tx, order.id, data.kind, lines);
      await tx.recommendationLine.deleteMany({ where });
    }
    await tx.recommendationDocument.update({ where: { id: documentId }, data: { updatedAt: new Date() } });
  });
}

export async function transferRecommendationsToOrder(companyId: string, documentId: string, targetOrderId: string | null, ids: string[]) {
  const orderId = orderTargetSchema.parse(targetOrderId);
  const uniqueIds = [...new Set(lineIdsSchema.parse(ids))];
  return prisma.$transaction(async (tx) => {
    const existing = orderId === null ? null : await lockEditableOrder(tx, companyId, orderId);
    const document = await lockDocument(tx, companyId, documentId, existing ? vehicleIdFor(existing) : undefined);
    const { where, lines } = await selectedLines(tx, document.id, uniqueIds);
    let order = existing;
    if (!order) {
      const vehicle = await ownVehicle(tx, companyId, document.vehicleId);
      order = await createOrderInTransaction(tx, companyId, { clientId: vehicle.clientId, vehicleId: vehicle.id });
    }
    for (const kind of ["WORK", "ITEM"] as const) {
      const group = lines.filter((line) => line.kind === kind);
      if (group.length) await insertInOrder(tx, order.id, kind, group);
    }
    await tx.recommendationLine.deleteMany({ where });
    await tx.recommendationDocument.update({ where: { id: document.id }, data: { updatedAt: new Date() } });
    return order.id;
  });
}

async function insertInOrder(
  tx: Tx, orderId: string, kind: LineKind, lines: RecommendationLine[],
) {
  if (kind === "WORK") {
    const { _max } = await tx.workOrderWork.aggregate({ where: { orderId }, _max: { position: true } });
    await tx.workOrderWork.createMany({
      data: lines.map((line, index) => ({
        orderId, name: line.name, workId: line.workId, normHours: line.qty,
        unitNormHours: line.unitNormHours, multiplicity: line.multiplicity, executorPercent: line.executorPercent,
        price: line.price, discount: line.discount, discountSum: line.discountSum, position: (_max.position ?? -1) + index + 1,
      })),
    });
  } else {
    const { _max } = await tx.workOrderItem.aggregate({ where: { orderId }, _max: { position: true } });
    await tx.workOrderItem.createMany({
      data: lines.map((line, index) => ({
        orderId, name: line.name, productId: line.productId, qty: line.qty, article: line.article, brand: line.brand, unit: line.unit,
        note: line.comment, cost: line.cost, price: line.price, discount: line.discount, discountSum: line.discountSum,
        position: (_max.position ?? -1) + index + 1,
      })),
    });
  }
}
