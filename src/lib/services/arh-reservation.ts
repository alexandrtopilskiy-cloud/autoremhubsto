import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../db";
import { isLocalRuntime } from "../local-runtime";
import { UserError } from "../errors";
import { authenticateArhToken, hashArhToken } from "./arh-connection";
import { availabilityInput } from "./arh-availability";
import { resolveArhWorkGroup } from "./arh-schedule-mapping";
import { companyWorkWindows, MAX_PLANNING_OPERATIONS } from "./arh-schedule-planner";
import { checkBookingSlot, lockSchedule } from "./order-booking";

const id = z.string().min(1).max(128);
const segmentSchema = z.object({
  operationId: id,
  workplaceId: id,
  start: z.iso.datetime(),
  end: z.iso.datetime(),
  durationMinutes: z.number().int().min(1).max(1440),
  reservedMinutes: z.number().int().min(1).max(1440),
}).strict();
const routeSchema = z.object({
  start: z.iso.datetime(),
  end: z.iso.datetime(),
  segments: z.array(segmentSchema).min(1).max(MAX_PLANNING_OPERATIONS),
}).strict();
export const holdInput = z.object({
  requestId: z.string().uuid(),
  commandId: z.string().uuid(),
  revision: z.number().int().min(0).max(2147483647),
  availability: availabilityInput,
  route: routeSchema,
}).strict();

type HoldInput = z.infer<typeof holdInput>;
type Route = z.infer<typeof routeSchema>;
type Tx = Prisma.TransactionClient;
const HOLD_LABEL = "зарезервировано ARH";
const MINUTE = 60_000;
const GRID = 15 * MINUTE;
const MAX_PAYLOAD_BYTES = 64 * 1024;

export class ReservationError extends Error {
  constructor(public readonly code: string, public readonly operationId?: string) {
    super(code);
    this.name = "ReservationError";
  }
}

function normalizedRoute(route: Route): Route {
  return {
    start: new Date(route.start).toISOString(),
    end: new Date(route.end).toISOString(),
    segments: route.segments.map(segment => ({
      ...segment, start: new Date(segment.start).toISOString(), end: new Date(segment.end).toISOString(),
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
    if (segment.durationMinutes !== op.durationMinutes || segment.reservedMinutes !== reserved ||
        !Number.isFinite(start) || !Number.isFinite(end) ||
        (index === 0 ? start !== previousEnd : start < previousEnd) ||
        (start + company.utcOffset * MINUTE) % GRID !== 0 ||
        end - start !== reserved * MINUTE ||
        !working.some(window => start >= window.start && end <= window.end)) {
      throw new ReservationError("invalid_route", segment.operationId);
    }
    previousEnd = end;
    seen.add(segment.operationId);
  }
  if (previousEnd !== Date.parse(route.end)) throw new ReservationError("invalid_route");
}

const withSegments = {
  segments: { orderBy: { ordinal: "asc" as const }, include: { appointment: true } },
} satisfies Prisma.ArhReservationInclude;
type StoredHold = Prisma.ArhReservationGetPayload<{ include: typeof withSegments }>;

function holdResult(row: StoredHold) {
  const parsed = routeSchema.safeParse(row.routeSnapshot);
  if (!parsed.success || row.state !== "HELD" || row.segments.length !== parsed.data.segments.length) {
    throw new ReservationError("reservation_inconsistent");
  }
  for (const [i, segment] of parsed.data.segments.entries()) {
    const linked = row.segments[i];
    const appt = linked.appointment;
    if (linked.ordinal !== i || linked.operationId !== segment.operationId ||
        appt.companyId !== row.companyId || appt.workplaceId !== segment.workplaceId ||
        appt.startAt.toISOString() !== segment.start || appt.endAt.toISOString() !== segment.end ||
        appt.stage !== "NEW" || appt.reason !== HOLD_LABEL || appt.orderId !== null) {
      throw new ReservationError("reservation_inconsistent");
    }
  }
  return {
    version: 1 as const, reservationId: row.id, connectionId: row.connectionId,
    requestId: row.requestId, revision: row.requestRevision, state: row.state,
    route: parsed.data,
  };
}

async function ensureAuthority(tx: Tx, context: NonNullable<Awaited<ReturnType<typeof authenticateArhToken>>>, token: string) {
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
  // Cloud-only foundation. Until the reciprocal activation gate and replica
  // protocol are implemented, even a paired but inactive PC is not eligible.
  if ((company.offlineReserve && company.offlineReserve.phase !== "ONLINE") ||
      company.offlineReserve?.workstation || company.desktopSync) {
    throw new ReservationError("station_unavailable");
  }
  return company;
}

/**
 * Dormant service (not wired to any HTTP route, UI or workflow).
 * Creates an entire hold or nothing; only one initial hold for a given ARH
 * request. Confirmation, release and rebooking are separate increments.
 * Activation requires guarding all legacy writers and offline enrollment.
 */
export async function createArhHold(token: string, raw: unknown) {
  if (isLocalRuntime()) throw new ReservationError("station_unavailable");
  const context = await authenticateArhToken(token);
  if (!context) throw new ReservationError("unauthorized");
  const parsed = holdInput.safeParse(raw);
  if (!parsed.success) throw new ReservationError("invalid_request");
  const input = parsed.data;
  if (input.availability.connectionId !== context.connectionId) throw new ReservationError("unauthorized");
  const serialized = JSON.stringify(input);
  if (Buffer.byteLength(serialized, "utf8") > MAX_PAYLOAD_BYTES) throw new ReservationError("payload_too_large");
  const payloadHash = createHash("sha256").update(serialized).digest("hex");
  const { companyId, connectionId } = context;

  return prisma.$transaction(async tx => {
    const company = await ensureAuthority(tx, context, token);
    const key = { companyId, connectionId, commandId: input.commandId };
    const previous = await tx.arhReservation.findUnique({
      where: { companyId_connectionId_commandId: key }, include: withSegments,
    });
    if (previous) {
      if (previous.payloadHash !== payloadHash) throw new ReservationError("idempotency_conflict");
      return holdResult(previous);
    }
    if (await tx.arhReservation.findUnique({
      where: { companyId_connectionId_requestId: { companyId, connectionId, requestId: input.requestId } },
      select: { id: true },
    })) throw new ReservationError("reservation_exists");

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
        await checkBookingSlot(tx, companyId, segment.workplaceId, new Date(segment.start), new Date(segment.end));
      } catch (error) {
        if (error instanceof UserError) throw new ReservationError("slot_conflict", segment.operationId);
        throw error;
      }
    }

    // All checks completed before the first write. The same schedule lock
    // remains held until every appointment and metadata row commits.
    if (Date.parse(input.route.start) < Date.now()) throw new ReservationError("invalid_route");
    const route = normalizedRoute(input.route);
    const hold = await tx.arhReservation.create({
      data: { ...key, requestId: input.requestId, requestRevision: input.revision, payloadHash, routeSnapshot: route },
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
    return holdResult(row);
  });
}
