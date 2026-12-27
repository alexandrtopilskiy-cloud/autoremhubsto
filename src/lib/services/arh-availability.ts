import { z } from "zod";
import { prisma } from "../db";
import { isLocalRuntime } from "../local-runtime";
import { hashArhToken, type authenticateArhToken } from "./arh-connection";
import { lockSchedule } from "./order-booking";
import { remoteGroupKey, resolveArhWorkGroup } from "./arh-schedule-mapping";
import { reservationResult, ReservationError, withSegments } from "./arh-reservation-receipt";
import {
  companyWorkWindows, planArhRoutes, PlanningError,
  MAX_OPERATION_MINUTES, MAX_PLANNING_DAYS, MAX_PLANNING_OPERATIONS, MAX_PLANNING_OPTIONS, MAX_PLANNING_POSTS,
} from "./arh-schedule-planner";

const id = z.string().min(1).max(128);
const operationSchema = z.object({
  operationId: id,
  workTypeId: z.string().regex(/^[1-9][0-9]{0,18}$/),
  groupCode: z.string().regex(/^[A-Z]{2}$/),
  groupName: z.string().min(1).max(255).refine(name => name.trim().length > 0),
  durationMinutes: z.number().int().min(1).max(MAX_OPERATION_MINUTES),
  dependsOn: z.array(id).max(MAX_PLANNING_OPERATIONS),
}).strict();

// The connected ARH SERVER supplies its canonical catalog identity, not a
// browser-selected group or any local STO identifier. Repeated work types may
// occur on different lines, but must have the same authoritative identity.
export const availabilityInput = z.object({
  connectionId: z.string().uuid(),
  from: z.iso.datetime(),
  to: z.iso.datetime(),
  operations: z.array(operationSchema).min(1).max(MAX_PLANNING_OPERATIONS),
  limit: z.number().int().min(1).max(MAX_PLANNING_OPTIONS).default(10),
  replacePlan: z.literal(true).optional(),
}).strict().superRefine((data, ctx) => {
  const start = Date.parse(data.from), end = Date.parse(data.to);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start ||
      end - start > MAX_PLANNING_DAYS * 86_400_000) {
    ctx.addIssue({ code: "custom", path: ["to"], message: "Invalid planning horizon" });
  }
  const byType = new Map<string, string>();
  for (const [index, op] of data.operations.entries()) {
    const key = remoteGroupKey(op);
    if (byType.has(op.workTypeId) && byType.get(op.workTypeId) !== key) {
      ctx.addIssue({ code: "custom", path: ["operations", index], message: "Conflicting catalog identity" });
    }
    byType.set(op.workTypeId, key);
  }
});

// Replacement is an advisory-only parameter. Mutations continue to parse
// the strict base schema and independently verify the old reservation.
export const availabilityPreviewInput = availabilityInput.safeExtend({
  replacement: z.object({
    requestId: z.string().uuid(),
    reservationId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
    revision: z.number().int().min(0).max(2147483647),
  }).strict().optional(),
});

export type AvailabilityInput = z.infer<typeof availabilityInput>;
type AvailabilityPreviewInput = z.infer<typeof availabilityPreviewInput>;
type AuthenticatedConnection = NonNullable<Awaited<ReturnType<typeof authenticateArhToken>>>;

export class AvailabilityError extends Error {
  constructor(public readonly status: number, public readonly code: string) {
    super(code);
    this.name = "AvailabilityError";
  }
}

const MAX_BUSY_INTERVALS = 20_000;

/** Read-only snapshot under the same advisory locks as appointment mutations
 * and offline transitions. No remote HTTP, PII, or persistent bookings.
 * The result is a proposal only; a future reservation must revalidate it.
 */
export async function getArhAvailability(
  context: AuthenticatedConnection, token: string, input: AvailabilityPreviewInput,
) {
  if (isLocalRuntime()) throw new AvailabilityError(404, "not_available");
  if (context.connectionId !== input.connectionId) throw new AvailabilityError(401, "unauthorized");
  const { companyId } = context;
  const { replacement, ...baseInput } = input;
  if (input.replacePlan && !replacement) throw new AvailabilityError(400, "invalid_request");
  // Never look up a client-supplied appointment ID or exempt another
  // request/connection, a confirmed reservation or a released cycle.
  const replacementWhere = replacement ? {
    companyId, connectionId: context.connectionId, requestId: replacement.requestId,
    id: replacement.reservationId, requestRevision: replacement.revision, state: "HELD" as const,
  } : null;
  const snapshot = await prisma.$transaction(async tx => {
    await lockSchedule(tx, companyId);
    // Revalidate after waiting for the schedule lock; no stale/revoked
    // credentials can be used to select another tenant or its configuration.
    const connection = await tx.arhConnection.findFirst({
      where: {
        id: context.id, companyId, connectionId: input.connectionId,
        incomingTokenHash: hashArhToken(token), active: true, revokedAt: null,
        company: { platformBlockedAt: null },
      },
      select: { id: true },
    });
    if (!connection) throw new AvailabilityError(401, "unauthorized");

    const company = await tx.company.findUniqueOrThrow({
      where: { id: companyId },
      select: {
        dayStart: true, dayEnd: true, utcOffset: true, platformBlockedAt: true,
        offlineReserve: { select: { phase: true, workstation: { select: { companyId: true } } } },
        desktopSync: { select: { leaseUntil: true, localMode: true, shutdownId: true, detachRequestedAt: true } },
      },
    });
    if (company.platformBlockedAt) throw new AvailabilityError(401, "unauthorized");
    const now = Date.now();
    const desktop = company.desktopSync;
    if ((company.offlineReserve && company.offlineReserve.phase !== "ONLINE") ||
        desktop?.localMode != null || desktop?.detachRequestedAt != null ||
        (desktop?.leaseUntil && (desktop.leaseUntil.getTime() <= now || desktop.shutdownId)) ||
        (replacement && (desktop || company.offlineReserve?.workstation))) {
      throw new AvailabilityError(409, "station_unavailable");
    }
    const horizon = { start: Math.max(Date.parse(input.from), now), end: Date.parse(input.to) };
    if (horizon.end <= horizon.start) throw new AvailabilityError(400, "invalid_horizon");

    let priorRoute: ReturnType<typeof reservationResult>["route"] | null = null;
    let ownAppointmentIds: string[] = [];
    if (replacementWhere) {
      const row = await tx.arhReservation.findFirst({ where: replacementWhere, include: withSegments });
      if (!row) throw new AvailabilityError(409, "replacement_unavailable");
      try {
        priorRoute = reservationResult(row).route;
      } catch (error) {
        if (error instanceof ReservationError) throw new AvailabilityError(409, error.code);
        throw error;
      }
      const original = availabilityInput.safeParse({ ...baseInput, operations: row.operationsSnapshot });
      if (!original.success) throw new AvailabilityError(409, "operation_snapshot_unavailable");
      const previousOperations = original.data.operations;
      if (priorRoute.segments.length !== previousOperations.length ||
          new Set(priorRoute.segments.map(segment => segment.operationId)).size !== previousOperations.length ||
          priorRoute.segments.some(segment => !previousOperations.some(op =>
            op.operationId === segment.operationId && op.durationMinutes === segment.durationMinutes &&
            Math.ceil(op.durationMinutes / 15) * 15 === segment.reservedMinutes))) {
        throw new AvailabilityError(409, "reservation_inconsistent");
      }
      if (!input.replacePlan && JSON.stringify(previousOperations) !== JSON.stringify(input.operations)) {
        throw new AvailabilityError(409, "operation_set_changed");
      }
      const orderedIds = new Map(priorRoute.segments.map((segment, index) => [segment.operationId, index]));
      if (previousOperations.some(op => op.dependsOn.some(dep =>
        !orderedIds.has(dep) || orderedIds.get(dep)! >= orderedIds.get(op.operationId)!))) {
        throw new AvailabilityError(409, "reservation_inconsistent");
      }
      ownAppointmentIds = row.segments.map(segment => segment.appointmentId);
    }

    const workIds = [...new Set(input.operations.map(op => op.workTypeId))];
    const identities = [...new Map(input.operations.map(op => [remoteGroupKey(op), {
      remoteGroupCode: op.groupCode, remoteGroupName: op.groupName,
    }])).values()];
    const overrides = await tx.arhWorkMapping.findMany({
      where: { companyId, remoteWorkTypeId: { in: workIds } },
      select: { remoteWorkTypeId: true, workGroupId: true },
    });
    const mappings = await tx.arhWorkGroupMapping.findMany({
      where: { companyId, OR: identities },
      select: { remoteGroupCode: true, remoteGroupName: true, workGroupId: true },
    });
    const operations = input.operations.map(op => ({
      id: op.operationId,
      workGroupId: resolveArhWorkGroup({ id: op.workTypeId, groupCode: op.groupCode, groupName: op.groupName }, overrides, mappings),
      durationMinutes: op.durationMinutes,
      dependsOn: op.dependsOn,
    }));
    // The existing rebook contract preserves exact segment order even for
    // independent operations. Stable topological ordering follows the
    // original route if we feed it in that order.
    if (priorRoute && !input.replacePlan) {
      const order = new Map(priorRoute.segments.map((segment, index) => [segment.operationId, index]));
      operations.sort((a, b) => order.get(a.id)! - order.get(b.id)!);
    }
    const groupIds = [...new Set(operations.flatMap(op => op.workGroupId ? [op.workGroupId] : []))];
    const workplaces = await tx.workplace.findMany({
      where: { companyId, active: true, capabilities: { some: { workGroupId: { in: groupIds } } } },
      take: MAX_PLANNING_POSTS + 1,
      orderBy: [{ position: "asc" }, { id: "asc" }],
      select: {
        id: true, active: true, position: true,
        capabilities: {
          where: { workGroupId: { in: groupIds } },
          select: { workGroupId: true },
        },
      },
    });
    if (workplaces.length > MAX_PLANNING_POSTS) throw new AvailabilityError(422, "planning_limit");
    const appointments = await tx.appointment.findMany({
      where: {
        companyId, workplaceId: { in: workplaces.map(post => post.id) },
        ...(ownAppointmentIds.length ? { id: { notIn: ownAppointmentIds } } : {}),
        stage: { not: "CANCELLED" },
        startAt: { lt: new Date(horizon.end) },
        endAt: { gt: new Date(horizon.start) },
      },
      take: MAX_BUSY_INTERVALS + 1,
      select: { workplaceId: true, startAt: true, endAt: true },
    });
    if (appointments.length > MAX_BUSY_INTERVALS) throw new AvailabilityError(422, "planning_limit");
    const working = companyWorkWindows(horizon, company.utcOffset, company.dayStart, company.dayEnd);
    const busy = new Map<string, { start: number; end: number }[]>();
    for (const appt of appointments) {
      const intervals = busy.get(appt.workplaceId) ?? [];
      intervals.push({ start: appt.startAt.getTime(), end: appt.endAt.getTime() });
      busy.set(appt.workplaceId, intervals);
    }
    const posts = workplaces.map(post => ({
      id: post.id, position: post.position, active: post.active,
      workGroupIds: post.capabilities.map(capability => capability.workGroupId),
      working, busy: busy.get(post.id) ?? [],
    }));
    // Public-to-the-paired-ARH catalog only; no customer or appointment data.
    const catalog = await tx.workplace.findMany({
      where: { companyId, active: true },
      orderBy: [{ position: "asc" }, { id: "asc" }],
      take: 51,
      select: { id: true, name: true, capabilities: {
        take: 31, orderBy: { workGroupId: "asc" },
        select: { workGroup: { select: { name: true } } },
      } },
    });
    const capabilities = {
      dayStart: company.dayStart, dayEnd: company.dayEnd,
      truncated: catalog.length > 50 || catalog.some(post => post.capabilities.length > 30),
      posts: catalog.slice(0, 50).map(post => ({
        id: post.id, name: post.name.slice(0, 128),
        groups: post.capabilities.slice(0, 30).map(cap => cap.workGroup.name.slice(0, 128)).sort(),
      })),
    };
    return { horizon, utcOffset: company.utcOffset, operations, posts, generatedAt: now, priorRoute, capabilities };
  });
  const routes = planArhRoutes({
    ...snapshot, preferSinglePost: input.replacePlan === true, allowOvernight: process.env.STO_ARH_OVERNIGHT_PLANNING === "1", limit: snapshot.priorRoute ? Math.min(MAX_PLANNING_OPTIONS, input.limit + 1) : input.limit,
  }).map(route => ({
    start: new Date(route.start).toISOString(), end: new Date(route.end).toISOString(),
    segments: route.segments.map(({ workIntervals, ...segment }) => ({
      ...segment, start: new Date(segment.start).toISOString(), end: new Date(segment.end).toISOString(),
      ...(workIntervals ? { workIntervals: workIntervals.map(w => ({ start: new Date(w.start).toISOString(), end: new Date(w.end).toISOString() })) } : {}),
    })),
  })).filter(route => {
    const prior = snapshot.priorRoute;
    // Route comparison by explicit fields, independent of JSON property order.
    return input.replacePlan === true || prior === null || prior.segments.length !== route.segments.length || prior.start !== route.start || prior.end !== route.end ||
      prior.segments.some((segment, i) => {
        const proposed = route.segments[i];
        return segment.operationId !== proposed.operationId || segment.workplaceId !== proposed.workplaceId ||
          segment.start !== proposed.start || segment.end !== proposed.end ||
          segment.durationMinutes !== proposed.durationMinutes || segment.reservedMinutes !== proposed.reservedMinutes ||
          JSON.stringify(segment.workIntervals) !== JSON.stringify(proposed.workIntervals);
      });
  }).slice(0, input.limit);
  // An expired lease or revocation occurring while computing makes this
  // advisory response unusable. Recheck connection/online state before return.
  const current = await prisma.arhConnection.findFirst({
    where: {
      id: context.id, companyId, connectionId: input.connectionId,
      incomingTokenHash: hashArhToken(token), active: true, revokedAt: null,
      company: { platformBlockedAt: null },
    },
    select: { company: { select: {
      offlineReserve: { select: { phase: true, workstation: { select: { companyId: true } } } },
      desktopSync: { select: { leaseUntil: true, localMode: true, shutdownId: true, detachRequestedAt: true } },
    } } },
  });
  if (!current) throw new AvailabilityError(401, "unauthorized");
  const desktop = current.company.desktopSync;
  if ((current.company.offlineReserve && current.company.offlineReserve.phase !== "ONLINE") ||
      desktop?.localMode != null || desktop?.detachRequestedAt != null ||
      (desktop?.leaseUntil && (desktop.leaseUntil.getTime() <= Date.now() || desktop.shutdownId)) ||
      (replacement && (desktop || current.company.offlineReserve?.workstation))) {
    throw new AvailabilityError(409, "station_unavailable");
  }
  // A concurrent rebook/confirm/release invalidates an advisory response
  // which was computed with the prior hold's exclusions.
  if (replacementWhere && !await prisma.arhReservation.findFirst({
    where: replacementWhere, select: { id: true },
  })) throw new AvailabilityError(409, "replacement_unavailable");
  return {
    version: 1 as const,
    connectionId: context.connectionId,
    generatedAt: new Date(snapshot.generatedAt).toISOString(),
    utcOffset: snapshot.utcOffset,
    advisory: true as const,
    capabilities: snapshot.capabilities,
    routes,
  };
}

export function availabilityFailure(error: unknown) {
  if (error instanceof AvailabilityError) return { status: error.status, body: { error: error.code } };
  if (error instanceof PlanningError) {
    const status = error.code === "INVALID_INPUT" || error.code === "INVALID_DEPENDENCIES" ? 422 : 409;
    return { status, body: { error: error.code.toLowerCase(), ...(error.operationId ? { operationId: error.operationId } : {}) } };
  }
  return { status: 503, body: { error: "availability_unavailable" } };
}

