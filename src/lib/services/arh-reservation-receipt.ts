import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { MAX_PLANNING_OPERATIONS, MAX_OPERATION_MINUTES, MAX_PLANNING_DAYS } from "./arh-schedule-planner";

const id = z.string().min(1).max(128);
const segmentSchema = z.object({
  operationId: id,
  workplaceId: id,
  start: z.iso.datetime(),
  end: z.iso.datetime(),
  durationMinutes: z.number().int().min(1).max(MAX_OPERATION_MINUTES),
  reservedMinutes: z.number().int().min(1).max(MAX_OPERATION_MINUTES),
  workIntervals: z.array(z.object({ start: z.iso.datetime(), end: z.iso.datetime() }).strict()).min(2).max(MAX_PLANNING_DAYS + 1).optional(),
}).strict();
export const routeSchema = z.object({
  start: z.iso.datetime(),
  end: z.iso.datetime(),
  segments: z.array(segmentSchema).min(1).max(MAX_PLANNING_OPERATIONS),
}).strict();
export const HOLD_LABEL = "зарезервировано ARH";
export const CONFIRMED_LABEL = "запись ARH";
export const RELEASED_LABEL = "резерв ARH снят";

export class ReservationError extends Error {
  constructor(public readonly code: string, public readonly operationId?: string) {
    super(code);
    this.name = "ReservationError";
  }
}

export const withSegments = {
  segments: { orderBy: { ordinal: "asc" as const }, include: { appointment: true } },
} satisfies Prisma.ArhReservationInclude;
type StoredHold = Prisma.ArhReservationGetPayload<{ include: typeof withSegments }>;

export function reservationResult(row: StoredHold) {
  const parsed = routeSchema.safeParse(row.routeSnapshot);
  if (!parsed.success || row.segments.length !== parsed.data.segments.length) {
    throw new ReservationError("reservation_inconsistent");
  }
  const stage = row.state === "HELD" ? "NEW" : row.state === "CONFIRMED" ? "CONFIRMED" : "CANCELLED";
  const reason = row.state === "HELD" ? HOLD_LABEL : row.state === "CONFIRMED" ? CONFIRMED_LABEL : RELEASED_LABEL;
  for (const [i, segment] of parsed.data.segments.entries()) {
    const linked = row.segments[i];
    const appt = linked.appointment;
    if (linked.ordinal !== i || linked.operationId !== segment.operationId ||
        appt.companyId !== row.companyId || appt.workplaceId !== segment.workplaceId ||
        appt.startAt.toISOString() !== segment.start || appt.endAt.toISOString() !== segment.end ||
        appt.stage !== stage || appt.reason !== reason || appt.orderId !== null ||
        appt.clientId !== null || appt.vehicleId !== null || appt.contactName !== null || appt.contactPhone !== null) {
      throw new ReservationError("reservation_inconsistent");
    }
  }
  return {
    version: 1 as const, reservationId: row.id, connectionId: row.connectionId,
    requestId: row.requestId, revision: row.requestRevision, state: row.state,
    route: parsed.data,
  };
}

