import { z } from "zod";
import { prisma } from "../db";
import { isLocalRuntime } from "../local-runtime";
import { hashArhToken, type authenticateArhToken } from "./arh-connection";
import { lockSchedule } from "./order-booking";
import { remoteGroupKey, resolveArhWorkGroup } from "./arh-schedule-mapping";
import {
  companyWorkWindows, planArhRoutes, PlanningError,
  MAX_PLANNING_DAYS, MAX_PLANNING_OPERATIONS, MAX_PLANNING_OPTIONS, MAX_PLANNING_POSTS,
} from "./arh-schedule-planner";

const id = z.string().min(1).max(128);
const operationSchema = z.object({
  operationId: id,
  workTypeId: z.string().regex(/^[1-9][0-9]{0,18}$/),
  groupCode: z.string().regex(/^[A-Z]{2}$/),
  groupName: z.string().min(1).max(255).refine(name => name.trim().length > 0),
  durationMinutes: z.number().int().min(1).max(1440),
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

export type AvailabilityInput = z.infer<typeof availabilityInput>;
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
  context: AuthenticatedConnection, token: string, input: AvailabilityInput,
) {
  if (isLocalRuntime()) throw new AvailabilityError(404, "not_available");
  if (context.connectionId !== input.connectionId) throw new AvailabilityError(401, "unauthorized");
  const { companyId } = context;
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
        offlineReserve: { select: { phase: true } },
        desktopSync: { select: { leaseUntil: true, localMode: true, shutdownId: true, detachRequestedAt: true } },
      },
    });
    if (company.platformBlockedAt) throw new AvailabilityError(401, "unauthorized");
    const now = Date.now();
    const desktop = company.desktopSync;
    if ((company.offlineReserve && company.offlineReserve.phase !== "ONLINE") ||
        desktop?.localMode != null || desktop?.detachRequestedAt != null ||
        (desktop?.leaseUntil && (desktop.leaseUntil.getTime() <= now || desktop.shutdownId))) {
      throw new AvailabilityError(409, "station_unavailable");
    }
    const horizon = { start: Math.max(Date.parse(input.from), now), end: Date.parse(input.to) };
    if (horizon.end <= horizon.start) throw new AvailabilityError(400, "invalid_horizon");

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
    return { horizon, utcOffset: company.utcOffset, operations, posts, generatedAt: now };
  });
  const routes = planArhRoutes({ ...snapshot, limit: input.limit });
  // An expired lease or revocation occurring while computing makes this
  // advisory response unusable. Recheck connection/online state before return.
  const current = await prisma.arhConnection.findFirst({
    where: {
      id: context.id, companyId, connectionId: input.connectionId,
      incomingTokenHash: hashArhToken(token), active: true, revokedAt: null,
      company: { platformBlockedAt: null },
    },
    select: { company: { select: {
      offlineReserve: { select: { phase: true } },
      desktopSync: { select: { leaseUntil: true, localMode: true, shutdownId: true, detachRequestedAt: true } },
    } } },
  });
  if (!current) throw new AvailabilityError(401, "unauthorized");
  const desktop = current.company.desktopSync;
  if ((current.company.offlineReserve && current.company.offlineReserve.phase !== "ONLINE") ||
      desktop?.localMode != null || desktop?.detachRequestedAt != null ||
      (desktop?.leaseUntil && (desktop.leaseUntil.getTime() <= Date.now() || desktop.shutdownId))) {
    throw new AvailabilityError(409, "station_unavailable");
  }
  return {
    version: 1 as const,
    connectionId: context.connectionId,
    generatedAt: new Date(snapshot.generatedAt).toISOString(),
    utcOffset: snapshot.utcOffset,
    advisory: true as const,
    routes: routes.map(route => ({
      start: new Date(route.start).toISOString(), end: new Date(route.end).toISOString(),
      segments: route.segments.map(segment => ({
        ...segment, start: new Date(segment.start).toISOString(), end: new Date(segment.end).toISOString(),
      })),
    })),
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
