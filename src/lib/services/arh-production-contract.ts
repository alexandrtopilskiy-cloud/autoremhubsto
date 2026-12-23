import { z } from "zod";

const id = z.string().min(1).max(128);
const name = z.string().trim().min(1).max(512);
const dec = z.string().regex(/^\d{1,9}(\.\d{1,3})?$/);
const money = z.number().int().min(0).max(2147483647);
const work = z.object({
  operationId: z.string().uuid(), name, normHours: dec, quantity: dec,
  hourlyRate: money.nullable(), amount: money.nullable(),
}).strict();
const part = z.object({
  lineId: z.string().uuid(), name, article: z.string().max(512), brand: z.string().max(512),
  unit: z.string().max(64), quantity: dec, price: money, amount: money,
  fromManager: z.boolean(),
}).strict();

export const productionSnapshot = z.object({
  requestNumber: id, partsFromManager: z.boolean(), amount: money,
  acceptedAt: z.iso.datetime({ offset: true }).nullable(),
  mileage: z.number().int().min(0).max(999999999).nullable(),
  works: z.array(work).max(100), parts: z.array(part).max(100),
}).strict().refine(s => new Set(s.works.map(w => w.operationId)).size === s.works.length &&
  new Set(s.parts.map(p => p.lineId)).size === s.parts.length, "Duplicate lines");

export const productionInput = z.object({
  connectionId: z.string().uuid(), requestId: z.string().uuid(), commandId: z.string().uuid(),
  revision: z.number().int().min(0).max(2147483647), stage: z.union([z.literal(4), z.literal(5), z.literal(6), z.literal(7), z.literal(10)]),
  occurredAt: z.iso.datetime({ offset: true }), snapshot: productionSnapshot,
  payment: z.object({ orderId: id, invoiceNumber: id, amount: money.min(1), paidAt: z.iso.date() }).strict().optional(),
}).strict().refine(input => (input.stage === 10) === (input.payment !== undefined), "Payment required only at stage 10");

export const localProductionInput = z.object({
  managerId: id.nullable(),
  works: z.array(z.object({ operationId: z.string().uuid(), executorId: id.nullable(), actualMinutes: z.number().int().min(0).max(100000).nullable() }).strict()).max(100),
  parts: z.array(z.object({ lineId: z.string().uuid(), productId: id }).strict()).max(100),
}).strict().refine(p => new Set(p.works.map(w => w.operationId)).size === p.works.length &&
  new Set(p.parts.map(w => w.lineId)).size === p.parts.length);
export const emptyLocalProduction = { managerId: null, works: [], parts: [] } as const;

export type ProductionSnapshot = z.infer<typeof productionSnapshot>;
export type LocalProduction = z.infer<typeof localProductionInput>;

/** Same-stage changes are authoritative snapshots; issue must follow ready.
 * Initial 5/6 supports a previously confirmed reservation at rollout. */
export function validProductionTransition(previous: number | null, next: number) {
  if (previous === null) return next >= 4 && next <= 6;
  if (next === 10) return previous === 7;
  return previous >= 4 && previous <= 6 && next >= 4 && next <= 7 && Math.abs(next - previous) <= 1;
}

export function productionDisplayStage(stage: number | null | undefined) {
  return stage === 5 || stage === 6 ? "IN_WORK" as const : (stage === 7 || stage === 10) ? "DONE" as const : "CONFIRMED" as const;
}

/** Preserve financial amount exactly after standard line rounding. */
export function amountDiscount(quantity: number, price: number, amount: number) {
  const gross = Math.round(quantity * price);
  if (!Number.isSafeInteger(gross) || gross > 2147483647 || !Number.isInteger(amount) || amount < 0 || amount > gross) return null;
  return gross - amount;
}
