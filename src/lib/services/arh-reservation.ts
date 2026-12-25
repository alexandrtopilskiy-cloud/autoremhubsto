import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../db";
import { isLocalRuntime } from "../local-runtime";
import { UserError } from "../errors";
import { authenticateArhToken, hashArhToken } from "./arh-connection";
import { availabilityInput } from "./arh-availability";
import { resolveArhWorkGroup } from "./arh-schedule-mapping";
import { companyWorkWindows, consumeWorkWindows } from "./arh-schedule-planner";
import { routeSchema, withSegments, reservationResult, ReservationError, HOLD_LABEL, CONFIRMED_LABEL, RELEASED_LABEL } from "./arh-reservation-receipt";
import { checkBookingSlot, lockSchedule } from "./order-booking";
import { reservationDetailsInput, resolveReservationDetails } from "./arh-reservation-details";
export { ReservationError } from "./arh-reservation-receipt";

const id = z.string().min(1).max(128);
export const holdInput = z.object({
  requestId: z.string().uuid(),
  commandId: z.string().uuid(),
  revision: z.number().int().min(0).max(2147483647),
  availability: availabilityInput,
  route: routeSchema,
  details: reservationDetailsInput.optional(),
}).strict();

export const rebookInput = holdInput.extend({ reservationId: id }).strict();

type HoldInput = z.infer<typeof holdInput>;
type Route = z.infer<typeof routeSchema>;
type Tx = Prisma.TransactionClient;
type TransitionTarget = "CONFIRMED" | "RELEASED";

export const reservationTransitionInput = z.object({
  connectionId: z.string().uuid(),
  reservationId: id,
  requestId: z.string().uuid(),
  commandId: z.string().uuid(),
  revision: z.number().int().min(0).max(2147483647),
  details: reservationDetailsInput.optional(),
}).strict();
const MINUTE = 60_000;
const GRID = 15 * MINUTE;
const MAX_PAYLOAD_BYTES = 64 * 1024;

function normalizedRoute(route: Route): Route {
  return {
    start: new Date(route.start).toISOString(),
    end: new Date(route.end).toISOString(),
    segments: route.segments.map(segment => ({
      ...segment, start: new Date(segment.start).toISOString(), end: new Date(segment.end).toISOString(),
      ...(segment.workIntervals ? { workIntervals: segment.workIntervals.map(w => ({ start: new Date(w.start).toISOString(), end: new Date(w.end).toISOString() })) } : {}),
    })),
  };
}

/** Verify the complete selected route independently of the advisory planner.
 * Selection may be a different valid placement, but never changes the
 * operation set, duration, serial execution, dependencies or grid.
 */
function checkRoute(input: HoldInput, company: { utcOffset: number; dayStart: number; dayEnd: number }, now: number) {
  const { availability, route } = input;
  const horizon = { start: Math.max(now, Date.parse(availability.from)), end: Date.parse(availability.to) };
  const ops = new Map(availability.operations.map(op => [op.operationId, op]));
  if (ops.size !== availability.operations.length || route.segments.length !== ops.size ||
      horizon.end <= horizon.start) throw new ReservationError("invalid_route");
  const working = companyWorkWindows(horizon, company.utcOffset, company.dayStart, company.dayEnd);
  const seen = new Set<string>();
  let previousEnd = Date.parse(route.start);
  for (const [index, segment] of route.segments.entries()) {
    const op = ops.get(segment.operationId);
    if (!op || seen.has(segment.operationId) ||
        op.dependsOn.length !== new Set(op.dependsOn).size ||
        !op.dependsOn.every(dep => seen.has(dep))) {
      throw new ReservationError("invalid_route", segment.operationId);
    }
    const start = Date.parse(segment.start), end = Date.parse(segment.end);
    const reserved = Math.ceil(op.durationMinutes / 15) * 15;
    const slices = consumeWorkWindows(working, start, reserved * MINUTE, company.utcOffset);
    const actual = segment.workIntervals?.map(w => ({ start: Date.parse(w.start), end: Date.parse(w.end) }));
    if (segment.durationMinutes !== op.durationMinutes || segment.reservedMinutes !== reserved ||
        !Number.isFinite(start) || !Number.isFinite(end) ||
        (index === 0 ? start !== previousEnd : start < previousEnd) ||
        (start + company.utcOffset * MINUTE) % GRID !== 0 ||
        start < horizon.start || end > horizon.end || !slices || slices.at(-1)?.end !== end ||
        (slices.length === 1 ? actual !== undefined : JSON.stringify(actual) !== JSON.stringify(slices))) {
      throw new ReservationError("invalid_route", segment.operationId);
    }
    previousEnd = end;
    seen.add(segment.operationId);
  }
  if (previousEnd !== Date.parse(route.end)) throw new ReservationError("invalid_route");
}

export async function ensureAuthority(tx: Tx, context: NonNullable<Awaited<ReturnType<typeof authenticateArhToken>>>, token: string) {
  const { companyId } = context;
  await lockSchedule(tx, companyId);
  // Serialize against station/connection changes in addition to the schedule
  // and reserve locks. No HTTP under a database lock.
  const [companyRow] = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "Company" WHERE id = ${companyId} AND "platformBlockedAt" IS NULL FOR SHARE
  `;
  if (!companyRow) throw new ReservationError("unauthorized");
  const [connection] = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "ArhConnection" WHERE id = ${context.id}
      AND "companyId" = ${companyId} AND "connectionId" = ${context.connectionId}::uuid
      AND "incomingTokenHash" = ${hashArhToken(token)}
      AND active AND "revokedAt" IS NULL FOR SHARE
  `;
  if (!connection) throw new ReservationError("unauthorized");
  const company = await tx.company.findUniqueOrThrow({
    where: { id: companyId },
    select: {
      utcOffset: true, dayStart: true, dayEnd: true,
      offlineReserve: { select: { phase: true, workstation: { select: { companyId: true } } } },
      desktopSync: { select: { companyId: true } },
    },
  });
  // Reciprocal offline gate exists, but replicas are not yet compatible.
  // Even a paired but inactive PC is not eligible.
  if ((company.offlineReserve && company.offlineReserve.phase !== "ONLINE") ||
      company.offlineReserve?.workstation || company.desktopSync) {
    throw new ReservationError("station_unavailable");
  }
  return company;
}

/** Validates the full route under schedule lock; only a verified existing
 * hold may supply its own linked appointments as capacity exclusions. */
async function validatePlacement(
  tx: Tx, companyId: string, company: { utcOffset: number; dayStart: number; dayEnd: number },
  input: HoldInput, ownAppointmentIds: string[] = [],
) {
  const ops = input.availability.operations;
  const identities = [...new Map(ops.map(op => [
    JSON.stringify([op.groupCode, op.groupName]), { remoteGroupCode: op.groupCode, remoteGroupName: op.groupName },
  ])).values()];
  const workIds = [...new Set(ops.map(op => op.workTypeId))];
  const overrides = await tx.arhWorkMapping.findMany({ where: { companyId, remoteWorkTypeId: { in: workIds } } });
  const mappings = await tx.arhWorkGroupMapping.findMany({ where: { companyId, OR: identities } });
  const groups = new Map(ops.map(op => [
    op.operationId, resolveArhWorkGroup({ id: op.workTypeId, groupCode: op.groupCode, groupName: op.groupName }, overrides, mappings),
  ]));
  const postIds = [...new Set(input.route.segments.map(segment => segment.workplaceId))].sort();
  // Also fence post deactivation/deletion, which does not currently use
  // the scheduling lock everywhere.
  const posts = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "Workplace" WHERE "companyId" = ${companyId}
      AND active AND id IN (${Prisma.join(postIds)}) ORDER BY id FOR SHARE
  `;
  const availablePosts = new Set(posts.map(post => post.id));
  const capabilities = await tx.workplaceCapability.findMany({
    where: { companyId, workplaceId: { in: postIds } },
    select: { workplaceId: true, workGroupId: true },
  });
  checkRoute(input, company, Date.now());
  for (const segment of input.route.segments) {
    const group = groups.get(segment.operationId);
    if (!group) throw new ReservationError("missing_mapping", segment.operationId);
    if (!availablePosts.has(segment.workplaceId) || !capabilities.some(cap =>
      cap.workplaceId === segment.workplaceId && cap.workGroupId === group)) {
      throw new ReservationError("no_capable_post", segment.operationId);
    }
    try {
      await checkBookingSlot(tx, companyId, segment.workplaceId, new Date(segment.start), new Date(segment.end), undefined, ownAppointmentIds);
    } catch (error) {
      if (error instanceof UserError) throw new ReservationError("slot_conflict", segment.operationId);
      throw error;
    }
  }
}

/**
 * Creates an entire hold or nothing. A request may start a new reservation
 * cycle after verified release, but never while any HELD or CONFIRMED cycle
 * remains. Revision order and command identities span all cycles.
 * HTTP mutations remain behind the environment-wide write switch.
 */
export async function createArhHold(token: string, raw: unknown) {
  if (isLocalRuntime()) throw new ReservationError("station_unavailable");
  const context = await authenticateArhToken(token);
  if (!context) throw new ReservationError("unauthorized");
  const parsed = holdInput.safeParse(raw);
  if (!parsed.success) throw new ReservationError("invalid_request");
  const input = parsed.data;
  if (input.availability.replacePlan) throw new ReservationError("invalid_request");
  if (input.availability.connectionId !== context.connectionId) throw new ReservationError("unauthorized");
  const serialized = JSON.stringify(input);
  if (Buffer.byteLength(serialized, "utf8") > MAX_PAYLOAD_BYTES) throw new ReservationError("payload_too_large");
  const payloadHash = createHash("sha256").update(serialized).digest("hex");
  const { companyId, connectionId } = context;

  return prisma.$transaction(async tx => {
    const company = await ensureAuthority(tx, context, token);
    const key = { companyId, connectionId, commandId: input.commandId };
    if (await tx.arhReservationCommand.findUnique({
      where: { companyId_connectionId_commandId: key }, select: { commandId: true },
    })) throw new ReservationError("idempotency_conflict");
    const previous = await tx.arhReservation.findUnique({
      where: { companyId_connectionId_commandId: key }, include: withSegments,
    });
    if (previous) {
      if (previous.payloadHash !== payloadHash) throw new ReservationError("idempotency_conflict");
      // An old hold command must not masquerade as a newly moved active hold.
      if (previous.state !== "HELD" || await tx.arhReservationCommand.findFirst({
        where: { companyId, reservationId: previous.id }, select: { commandId: true },
      })) throw new ReservationError("reservation_state_conflict");
      return reservationResult(previous);
    }
    const requestKey = { companyId, connectionId, requestId: input.requestId };
    // A released cycle stays immutable and no longer occupies capacity. A
    // newer command creates a fresh identity, rather than resurrecting it.
    if (await tx.arhReservation.findFirst({
      where: { ...requestKey, state: { in: ["HELD", "CONFIRMED"] } },
      select: { id: true },
    })) throw new ReservationError("reservation_exists");
    const latest = await tx.arhReservation.findFirst({
      where: requestKey, orderBy: { requestRevision: "desc" },
      select: { requestRevision: true },
    });
    if (latest && input.revision <= latest.requestRevision) throw new ReservationError("stale_revision");

    await validatePlacement(tx, companyId, company, input);

    // All checks completed before the first write. The same schedule lock
    // remains held until every appointment and metadata row commits.
    if (Date.parse(input.route.start) < Date.now()) throw new ReservationError("invalid_route");
    const route = normalizedRoute(input.route);
    const details = input.details ? await resolveReservationDetails(tx, companyId, input.details, route.segments.map(s => s.operationId)) : undefined;
    const hold = await tx.arhReservation.create({
      data: {
        ...key, requestId: input.requestId, requestRevision: input.revision, payloadHash,
        routeSnapshot: route, operationsSnapshot: input.availability.operations,
        ...(details ? { detailsSnapshot: details } : {}),
      },
      select: { id: true },
    });
    for (const [ordinal, segment] of route.segments.entries()) {
      const appt = await tx.appointment.create({
        data: {
          companyId, workplaceId: segment.workplaceId,
          startAt: new Date(segment.start), endAt: new Date(segment.end),
          stage: "NEW", reason: HOLD_LABEL,
        },
        select: { id: true },
      });
      await tx.arhReservationSegment.create({
        data: { companyId, reservationId: hold.id, operationId: segment.operationId, ordinal, appointmentId: appt.id },
      });
    }
    const row = await tx.arhReservation.findUniqueOrThrow({ where: { id: hold.id }, include: withSegments });
    return reservationResult(row);
  });
}

/**
 * Dormant lifecycle service: only HELD -> CONFIRMED or HELD -> RELEASED.
 * A confirmed appointment requires a separate reconciliation/work-order path
 * before it can be cancelled or moved. Never release committed work implicitly.
 */
async function transitionArhHold(token: string, raw: unknown, target: TransitionTarget) {
  if (isLocalRuntime()) throw new ReservationError("station_unavailable");
  const context = await authenticateArhToken(token);
  if (!context) throw new ReservationError("unauthorized");
  const parsed = reservationTransitionInput.safeParse(raw);
  if (!parsed.success || (target === "RELEASED" && parsed.data.details)) throw new ReservationError("invalid_request");
  const input = parsed.data;
  if (input.connectionId !== context.connectionId) throw new ReservationError("unauthorized");
  const { companyId, connectionId } = context;
  const key = { companyId, connectionId, commandId: input.commandId };
  const payloadHash = createHash("sha256").update(JSON.stringify([target, input])).digest("hex");

  return prisma.$transaction(async tx => {
    await ensureAuthority(tx, context, token);
    if (await tx.arhReservation.findUnique({
      where: { companyId_connectionId_commandId: key }, select: { id: true },
    })) throw new ReservationError("idempotency_conflict");
    const previous = await tx.arhReservationCommand.findUnique({
      where: { companyId_connectionId_commandId: key },
      include: { reservation: { include: withSegments } },
    });
    if (previous) {
      if (previous.payloadHash !== payloadHash) throw new ReservationError("idempotency_conflict");
      if (previous.reservation.state !== target || previous.reservation.requestRevision !== input.revision) {
        throw new ReservationError("reservation_state_conflict");
      }
      return reservationResult(previous.reservation);
    }
    // Address the exact cycle; an old command must never mutate a newer
    // reservation sharing the same request UUID.
    const row = await tx.arhReservation.findFirst({
      where: { companyId, connectionId, requestId: input.requestId, id: input.reservationId },
      include: withSegments,
    });
    if (!row) throw new ReservationError("reservation_not_found");
    if (input.revision <= row.requestRevision) throw new ReservationError("stale_revision");
    if (row.state !== "HELD") throw new ReservationError("reservation_state_conflict");
    const current = reservationResult(row);
    if (target === "CONFIRMED") {
      // Retain the reserved route in place. Do not recalculate durations or
      // choose other posts. A stale/past hold must be reconciled, not confirmed.
      const ids = [...new Set(current.route.segments.map(segment => segment.workplaceId))].sort();
      const posts = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM "Workplace" WHERE "companyId" = ${companyId}
          AND active AND id IN (${Prisma.join(ids)}) ORDER BY id FOR SHARE
      `;
      if (posts.length !== ids.length) throw new ReservationError("no_capable_post");
      if (Date.parse(current.route.start) < Date.now()) throw new ReservationError("invalid_route");
      for (const linked of row.segments) {
        const a = linked.appointment;
        try {
          await checkBookingSlot(tx, companyId, a.workplaceId, a.startAt, a.endAt, a.id);
        } catch (error) {
          if (error instanceof UserError) throw new ReservationError("slot_conflict", linked.operationId);
          throw error;
        }
      }
      if (Date.parse(current.route.start) < Date.now()) throw new ReservationError("invalid_route");
    }
    await tx.arhReservationCommand.create({
      data: { ...key, reservationId: row.id, revision: input.revision, target, payloadHash },
    });
    const details = target === "CONFIRMED" && input.details ? await resolveReservationDetails(tx, companyId, input.details, current.route.segments.map(s => s.operationId)) : undefined;
    await tx.arhReservation.update({
      where: { id: row.id }, data: { state: target, requestRevision: input.revision, ...(details ? { detailsSnapshot: details } : {}) },
    });
    // The trigger permits exactly this stage/label transition when matching
    // durable command and reservation state exist. No deletion, detachment or
    // unrestricted bypass, and any failure rolls back the complete route.
    const updated = await tx.appointment.updateMany({
      where: { companyId, id: { in: row.segments.map(segment => segment.appointmentId) }, stage: "NEW", reason: HOLD_LABEL },
      data: target === "CONFIRMED"
        ? { stage: "CONFIRMED", reason: CONFIRMED_LABEL }
        : { stage: "CANCELLED", reason: RELEASED_LABEL },
    });
    if (updated.count !== row.segments.length) throw new ReservationError("reservation_inconsistent");
    const result = await tx.arhReservation.findUniqueOrThrow({ where: { id: row.id }, include: withSegments });
    return reservationResult(result);
  });
}

export function confirmArhHold(token: string, raw: unknown) {
  return transitionArhHold(token, raw, "CONFIRMED");
}

export function releaseArhHold(token: string, raw: unknown) {
  return transitionArhHold(token, raw, "RELEASED");
}

/**
 * Atomic relocation of a preliminary hold: no changes to work identity,
 * durations, dependency order or linked appointment IDs. A failed placement
 * keeps the previous route occupied and leaves no journal entry.
 */
export async function rebookArhHold(token: string, raw: unknown) {
  if (isLocalRuntime()) throw new ReservationError("station_unavailable");
  const context = await authenticateArhToken(token);
  if (!context) throw new ReservationError("unauthorized");
  const parsed = rebookInput.safeParse(raw);
  if (!parsed.success) throw new ReservationError("invalid_request");
  const input = parsed.data;
  if (input.availability.connectionId !== context.connectionId) throw new ReservationError("unauthorized");
  const serialized = JSON.stringify(input);
  if (Buffer.byteLength(serialized, "utf8") > MAX_PAYLOAD_BYTES) throw new ReservationError("payload_too_large");
  const payloadHash = createHash("sha256").update("rebook\n" + serialized).digest("hex");
  const { companyId, connectionId } = context;
  const key = { companyId, connectionId, commandId: input.commandId };

  return prisma.$transaction(async tx => {
    const company = await ensureAuthority(tx, context, token);
    if (await tx.arhReservation.findUnique({
      where: { companyId_connectionId_commandId: key }, select: { id: true },
    })) throw new ReservationError("idempotency_conflict");
    const previous = await tx.arhReservationCommand.findUnique({
      where: { companyId_connectionId_commandId: key },
      include: { reservation: { include: withSegments } },
    });
    if (previous) {
      if (previous.target !== "HELD" || previous.payloadHash !== payloadHash) throw new ReservationError("idempotency_conflict");
      if (previous.reservation.state !== "HELD" || previous.reservation.requestRevision !== input.revision) {
        throw new ReservationError("reservation_state_conflict");
      }
      const result = reservationResult(previous.reservation);
      const recorded = routeSchema.safeParse(previous.routeAfter);
      if (!recorded.success || JSON.stringify(recorded.data) !== JSON.stringify(result.route)) {
        throw new ReservationError("reservation_inconsistent");
      }
      return result;
    }

    // Address the exact cycle; an old command must never mutate a newer
    // reservation sharing the same request UUID.
    const row = await tx.arhReservation.findFirst({
      where: { companyId, connectionId, requestId: input.requestId, id: input.reservationId },
      include: withSegments,
    });
    if (!row) throw new ReservationError("reservation_not_found");
    if (input.revision <= row.requestRevision) throw new ReservationError("stale_revision");
    if (row.state !== "HELD") throw new ReservationError("reservation_state_conflict");
    const current = reservationResult(row);

    // Reparse stored JSONB via the canonical schema (object property order in
    // PostgreSQL JSONB is not guaranteed). Older rows without this snapshot can
    // still confirm/release, but must not be relocated with guessed identities.
    const original = availabilityInput.safeParse({ ...input.availability, operations: row.operationsSnapshot });
    if (!original.success) throw new ReservationError("operation_snapshot_unavailable");
    const changedPlan = JSON.stringify(original.data.operations) !== JSON.stringify(input.availability.operations);
    if (input.availability.replacePlan !== true && (changedPlan ||
        current.route.segments.length !== input.route.segments.length ||
        current.route.segments.some((segment, i) => {
          const proposed = input.route.segments[i];
          return segment.operationId !== proposed.operationId || segment.durationMinutes !== proposed.durationMinutes ||
            segment.reservedMinutes !== proposed.reservedMinutes;
        }))) throw new ReservationError("operation_set_changed");

    const route = normalizedRoute(input.route);
    // Compare canonical parsed route objects to avoid JSONB key-order differences.
    if (!input.availability.replacePlan && JSON.stringify(routeSchema.parse(route)) === JSON.stringify(current.route)) {
      throw new ReservationError("route_unchanged");
    }
    await validatePlacement(tx, companyId, company, input, row.segments.map(segment => segment.appointmentId));
    if (Date.parse(route.start) < Date.now()) throw new ReservationError("invalid_route");
    await tx.arhReservationCommand.create({
      data: {
        ...key, reservationId: row.id, revision: input.revision, target: "HELD", payloadHash,
        routeBefore: current.route, routeAfter: route,
      },
    });
    const details = input.details ? await resolveReservationDetails(tx, companyId, input.details, route.segments.map(s => s.operationId)) : undefined;
    await tx.arhReservation.update({
      where: { id: row.id }, data: { requestRevision: input.revision, routeSnapshot: route,
        ...(input.availability.replacePlan ? { operationsSnapshot: input.availability.operations, detailsSnapshot: details ?? Prisma.DbNull }
          : details ? { detailsSnapshot: details } : {}) },
    });
    const replaceSegments = changedPlan || current.route.segments.some((segment, i) =>
      segment.operationId !== route.segments[i]?.operationId);
    if (replaceSegments) {
      // Only verified pristine HELD appointments can reach this path.
      // The exact previous route remains in the immutable command journal.
      // Replace the technical links and appointments under the schedule
      // lock in one transaction; a failed write restores all old capacity.
      const ids = row.segments.map(segment => segment.appointmentId);
      const unlinked = await tx.arhReservationSegment.deleteMany({ where: { companyId, reservationId: row.id } });
      if (unlinked.count !== ids.length) throw new ReservationError("reservation_inconsistent");
      const removed = await tx.appointment.deleteMany({ where: { companyId, id: { in: ids }, stage: "NEW", reason: HOLD_LABEL } });
      if (removed.count !== ids.length) throw new ReservationError("reservation_inconsistent");
      for (const [ordinal, segment] of route.segments.entries()) {
        const appt = await tx.appointment.create({ data: {
          companyId, workplaceId: segment.workplaceId, startAt: new Date(segment.start),
          endAt: new Date(segment.end), stage: "NEW", reason: HOLD_LABEL,
        }, select: { id: true } });
        await tx.arhReservationSegment.create({ data: {
          companyId, reservationId: row.id, operationId: segment.operationId, ordinal, appointmentId: appt.id,
        } });
      }
      return reservationResult(await tx.arhReservation.findUniqueOrThrow({ where: { id: row.id }, include: withSegments }));
    }
    // Same-plan relocation retains the existing appointment IDs.
    // The trigger checks exact old/new coordinates from the matching journal
    // entry. Skip unchanged segments; never detach or recreate an appointment.
    for (const [i, segment] of route.segments.entries()) {
      const old = current.route.segments[i];
      if (old.workplaceId === segment.workplaceId && old.start === segment.start && old.end === segment.end) continue;
      const linked = row.segments[i];
      await tx.appointment.update({
        where: { id: linked.appointmentId, companyId },
        data: { workplaceId: segment.workplaceId, startAt: new Date(segment.start), endAt: new Date(segment.end) },
      });
    }
    const result = await tx.arhReservation.findUniqueOrThrow({ where: { id: row.id }, include: withSegments });
    return reservationResult(result);
  });
}


export const reservationLookupInput = z.union([
  z.object({ requestId: z.string().uuid() }).strict(),
  z.object({ reservationId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/) }).strict(),
]);

/** Current authoritative reservation state for reconciliation of ambiguous
 * HTTP responses. By request UUID, select the latest revision (including a
 * released cycle if no newer hold exists); by reservation ID, select that
 * exact historical cycle. Neither exposes other connections or PII.
 * Remains read-only when new reservation writes are disabled.
 */
export async function getArhReservation(token: string, raw: unknown) {
  if (isLocalRuntime()) throw new ReservationError("station_unavailable");
  const context = await authenticateArhToken(token);
  if (!context) throw new ReservationError("unauthorized");
  const parsed = reservationLookupInput.safeParse(raw);
  if (!parsed.success) throw new ReservationError("invalid_request");
  const input = parsed.data;
  return prisma.$transaction(async tx => {
    await ensureAuthority(tx, context, token);
    const row = await tx.arhReservation.findFirst({
      where: {
        companyId: context.companyId, connectionId: context.connectionId,
        ...("requestId" in input ? { requestId: input.requestId } : { id: input.reservationId }),
      },
      orderBy: { requestRevision: "desc" },
      include: withSegments,
    });
    if (!row) throw new ReservationError("reservation_not_found");
    return reservationResult(row);
  });
}
