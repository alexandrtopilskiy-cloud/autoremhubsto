import { describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/db";
import { registerCompany } from "@/lib/services/accounts";
import { authenticateArhToken, generateArhToken, hashArhToken } from "@/lib/services/arh-connection";
import { availabilityInput, getArhAvailability } from "@/lib/services/arh-availability";
import { createArhHold, rebookArhHold, confirmArhHold, releaseArhHold, getArhReservation } from "@/lib/services/arh-reservation";
import { POST } from "@/app/api/integrations/v1/schedule/availability/route";

const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
const at = (time: string) => tomorrow + "T" + time + ":00.000Z";
const op = { operationId: "line-1", workTypeId: "123", groupCode: "LG", groupName: "Кузов", durationMinutes: 45, dependsOn: [] as string[] };

async function fixture(n: number) {
  const { company, user } = await registerCompany({
    companyName: "Workshop " + n, name: "Owner",
    email: "availability" + n + "@example.test", password: "password123",
  });
  const companyId = company.id;
  await prisma.company.update({ where: { id: companyId }, data: { utcOffset: 0, dayStart: 540, dayEnd: 720 } });
  const token = generateArhToken(), connectionId = randomUUID();
  await prisma.arhConnection.create({ data: {
    companyId, connectionId, remoteOrganizationId: String(n),
    incomingTokenHash: hashArhToken(token), outgoingToken: "unused-test-value", active: true,
  } });
  const post = await prisma.workplace.findFirstOrThrow({ where: { companyId }, orderBy: { position: "asc" } });
  const group = await prisma.workGroup.create({ data: { companyId, name: "Кузов" } });
  await prisma.workplaceCapability.create({ data: { companyId, workplaceId: post.id, workGroupId: group.id } });
  await prisma.arhWorkGroupMapping.create({ data: { companyId, remoteGroupCode: op.groupCode, remoteGroupName: op.groupName, workGroupId: group.id } });
  const master = await prisma.membership.findUniqueOrThrow({ where: { userId_companyId: { userId: user.id, companyId } } });
  return { companyId, connectionId, token, post, group, master };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;
function payload(connectionId: string) {
  return { connectionId, from: at("09:00"), to: at("12:00"), operations: [op], limit: 3 };
}
function call(a: Pick<Fixture, "token" | "connectionId">, body: unknown = payload(a.connectionId)) {
  return POST(new Request("https://example.test/api/integrations/v1/schedule/availability", {
    method: "POST",
    headers: { authorization: "Bearer " + a.token, "content-type": "application/json" },
    body: JSON.stringify(body),
  }));
}


function holdRequest(a: Fixture, start: string, end: string) {
  return {
    requestId: randomUUID(), commandId: randomUUID(), revision: 3,
    availability: payload(a.connectionId),
    route: {
      start: at(start), end: at(end),
      segments: [{ operationId: op.operationId, workplaceId: a.post.id, start: at(start), end: at(end),
        durationMinutes: 45, reservedMinutes: 45 }],
    },
  };
}

function replacementOf(receipt: { requestId: string; reservationId: string; revision: number }) {
  return { requestId: receipt.requestId, reservationId: receipt.reservationId, revision: receipt.revision };
}

describe("authenticated read-only ARH availability", () => {
  it("uses only the tenant's occupied intervals, excludes cancelled entries, rounds up and returns no customer data", async () => {
    const a = await fixture(1), b = await fixture(2);
    await prisma.appointment.createMany({ data: [
      { companyId: a.companyId, workplaceId: a.post.id, startAt: new Date(at("08:30")), endAt: new Date(at("09:30")), contactName: "SECRET CLIENT", contactPhone: "SECRET PHONE" },
      { companyId: a.companyId, workplaceId: a.post.id, startAt: new Date(at("09:30")), endAt: new Date(at("12:00")), stage: "CANCELLED" },
      { companyId: b.companyId, workplaceId: b.post.id, startAt: new Date(at("09:00")), endAt: new Date(at("12:00")) },
    ] });
    const data = payload(a.connectionId);
    data.operations = [{ ...op, durationMinutes: 31 }];
    const response = await call(a, data);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const result = await response.json();
    expect(result).toMatchObject({ version: 1, connectionId: a.connectionId, advisory: true, utcOffset: 0 });
    expect(result.capabilities).toMatchObject({ dayStart: 540, dayEnd: 720, truncated: false,
      posts: expect.arrayContaining([{ id: a.post.id, name: a.post.name, groups: ["Кузов"] }]),
    });
    expect(result.routes).toHaveLength(3);
    expect(result.routes[0]).toEqual({
      start: at("09:30"), end: at("10:15"),
      segments: [{ operationId: "line-1", workplaceId: a.post.id, start: at("09:30"), end: at("10:15"), durationMinutes: 31, reservedMinutes: 45 }],
    });
    expect(JSON.stringify(result)).not.toContain("SECRET");
    expect(JSON.stringify(result)).not.toContain(b.post.id);
    expect(await prisma.appointment.count({ where: { companyId: a.companyId } })).toBe(2);
    const unavailable = await call(b);
    expect(unavailable.status).toBe(200);
    expect((await unavailable.json()).routes).toEqual([]);
  });

  it("uses the exact saved group pair and gives individual exceptions precedence", async () => {
    const a = await fixture(1);
    const second = await prisma.workplace.findFirstOrThrow({ where: { companyId: a.companyId, id: { not: a.post.id } } });
    const group = await prisma.workGroup.create({ data: { companyId: a.companyId, name: "Двигатель" } });
    await prisma.workplaceCapability.create({ data: { companyId: a.companyId, workplaceId: second.id, workGroupId: group.id } });
    const body = payload(a.connectionId);
    body.operations = [{ ...op, groupName: "Двигатель" }];
    const missing = await call(a, body);
    expect(missing.status).toBe(409);
    expect(await missing.json()).toEqual({ error: "missing_mapping", operationId: "line-1" });
    await prisma.arhWorkMapping.create({ data: { companyId: a.companyId, remoteWorkTypeId: op.workTypeId, workGroupId: group.id } });
    const result = await call(a);
    expect(result.status).toBe(200);
    expect((await result.json()).routes[0].segments[0].workplaceId).toBe(second.id);
    await prisma.workplace.update({ where: { id: second.id }, data: { active: false } });
    const noPost = await call(a);
    expect(noPost.status).toBe(409);
    expect(await noPost.json()).toEqual({ error: "no_capable_post", operationId: "line-1" });
  });

  it("plans a complete sequential route with dependent operations on different posts", async () => {
    const a = await fixture(1);
    const second = await prisma.workplace.findFirstOrThrow({ where: { companyId: a.companyId, id: { not: a.post.id } } });
    const group = await prisma.workGroup.create({ data: { companyId: a.companyId, name: "Двигатель" } });
    await prisma.workplaceCapability.create({ data: { companyId: a.companyId, workplaceId: second.id, workGroupId: group.id } });
    await prisma.arhWorkGroupMapping.create({ data: { companyId: a.companyId, remoteGroupCode: "LG", remoteGroupName: "Двигатель", workGroupId: group.id } });
    const body = payload(a.connectionId);
    body.operations = [{ ...op, operationId: "line-2", workTypeId: "124", groupName: "Двигатель", dependsOn: ["line-1"] }, op];
    const response = await call(a, body);
    expect(response.status).toBe(200);
    const result = await response.json();
    expect(result.routes[0].segments).toEqual([
      { operationId: "line-1", workplaceId: a.post.id, start: at("09:00"), end: at("09:45"), durationMinutes: 45, reservedMinutes: 45 },
      { operationId: "line-2", workplaceId: second.id, start: at("09:45"), end: at("10:30"), durationMinutes: 45, reservedMinutes: 45 },
    ]);
  });

  it("rejects foreign connection, revoked and platform-blocked credentials", async () => {
    const a = await fixture(1), b = await fixture(2);
    expect((await call(a, payload(b.connectionId))).status).toBe(401);
    expect((await call({ ...a, token: generateArhToken() })).status).toBe(401);
    const stale = await authenticateArhToken(a.token);
    expect(stale).not.toBeNull();
    await prisma.arhConnection.update({ where: { companyId: a.companyId }, data: { active: false, revokedAt: new Date() } });
    expect((await call(a)).status).toBe(401);
    await expect(getArhAvailability(stale!, a.token, availabilityInput.parse(payload(a.connectionId)))).rejects.toMatchObject({ status: 401 });
    await prisma.company.update({ where: { id: b.companyId }, data: { platformBlockedAt: new Date() } });
    expect((await call(b)).status).toBe(401);
  });

  it("fails closed during expired lease, pending detach and offline phases", async () => {
    const a = await fixture(1);
    await prisma.offlineDesktopSync.create({ data: { companyId: a.companyId, deviceId: "test-device", leaseUntil: new Date(Date.now() - 60000) } });
    const response = await call(a);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "station_unavailable" });
    await prisma.offlineDesktopSync.update({ where: { companyId: a.companyId }, data: { leaseUntil: new Date(Date.now() + 60000), shutdownId: randomUUID(), detachRequestedAt: new Date() } });
    expect((await call(a)).status).toBe(409);
    await prisma.offlineDesktopSync.delete({ where: { companyId: a.companyId } });
    await prisma.offlineReserve.create({ data: { companyId: a.companyId, masterMembershipId: a.master.id, phase: "SYNCING" } });
    expect((await call(a)).status).toBe(409);
    await prisma.offlineReserve.update({ where: { companyId: a.companyId }, data: { phase: "ONLINE" } });
    expect((await call(a)).status).toBe(200);
  });

  it("rejects invalid limits, forged tenant data, conflicting work identities, oversized bodies and cycles", async () => {
    const a = await fixture(1), data = payload(a.connectionId);
    expect((await call(a, { ...data, companyId: "another" })).status).toBe(400);
    expect((await call(a, { ...data, limit: 21 })).status).toBe(400);
    expect((await call(a, { ...data, to: "2099-01-01T00:00:00Z" })).status).toBe(400);
    expect((await call(a, { ...data, operations: [op, { ...op, operationId: "line-2", groupName: "Двигатель" }] })).status).toBe(400);
    expect((await call(a, { ...data, operations: [{ ...op, groupName: "x".repeat(70_000) }] })).status).toBe(413);
    const cycle = await call(a, { ...data, operations: [{ ...op, dependsOn: ["line-1"] }] });
    expect(cycle.status).toBe(422);
    expect(await cycle.json()).toEqual({ error: "invalid_dependencies", operationId: "line-1" });
  });

  it("is inaccessible in the local cabinet", async () => {
    const a = await fixture(1);
    vi.stubEnv("STO_LOCAL_RUNTIME", "1");
    try { expect((await call(a)).status).toBe(404); }
    finally { vi.unstubAllEnvs(); }
  });

  it("can propose an overlapping replacement but never exempts foreign holds or local bookings", async () => {
    const a = await fixture(1);
    const input = holdRequest(a, "09:00", "09:45");
    const held = await createArhHold(a.token, input);
    const initial = await call(a);
    expect(initial.status).toBe(200);
    expect((await initial.json()).routes[0].start).toBe(at("09:45"));

    const local = await prisma.appointment.create({ data: {
      companyId: a.companyId, workplaceId: a.post.id, startAt: new Date(at("10:00")), endAt: new Date(at("10:30")),
      contactName: "LOCAL SECRET",
    } });
    const another = await createArhHold(a.token, holdRequest(a, "11:00", "11:45"));
    const old = await prisma.arhReservationSegment.findFirstOrThrow({
      where: { companyId: a.companyId, reservationId: held.reservationId }, include: { appointment: true },
    });
    const ordinary = await call(a);
    expect(ordinary.status).toBe(200);
    expect((await ordinary.json()).routes).toEqual([]);

    const replacement = replacementOf(held);
    const response = await call(a, { ...input.availability, replacement, limit: 1 });
    expect(response.status).toBe(200);
    const result = await response.json();
    // Exact old route is not a new option. A 15-minute move overlaps the
    // old hold, but ends before the ordinary booking begins.
    expect(result.routes).toHaveLength(1);
    expect(result.routes[0].start).toBe(at("09:15"));
    expect(result.routes[0].end).toBe(at("10:00"));
    expect(JSON.stringify(result)).not.toContain("LOCAL SECRET");
    expect(JSON.stringify(result)).not.toContain(held.reservationId);
    expect(await getArhReservation(a.token, { reservationId: held.reservationId })).toEqual(held);
    expect(await prisma.appointment.count({ where: { companyId: a.companyId } })).toBe(3);
    expect(await prisma.arhReservationCommand.count({ where: { companyId: a.companyId } })).toBe(0);
    // The existing mutation contract independently verifies the same
    // placement; replacement metadata remains preview-only.
    const rebook = { ...input, commandId: randomUUID(), revision: 4, reservationId: held.reservationId, route: result.routes[0] };
    const moved = await rebookArhHold(a.token, rebook);
    expect(moved).toMatchObject({ reservationId: held.reservationId, state: "HELD", revision: 4, route: result.routes[0] });
    const after = await prisma.arhReservationSegment.findFirstOrThrow({
      where: { companyId: a.companyId, reservationId: held.reservationId }, include: { appointment: true },
    });
    expect(after.appointmentId).toBe(old.appointmentId);
    expect(after.appointment.startAt.toISOString()).toBe(at("09:15"));
    expect(await prisma.appointment.findUniqueOrThrow({ where: { id: local.id } })).toEqual(local);
    expect(await getArhReservation(a.token, { reservationId: another.reservationId })).toEqual(another);
    expect(await prisma.appointment.count({ where: { companyId: a.companyId } })).toBe(3);
    expect((await call(a, { ...input.availability, replacement })).status).toBe(409);
  });

  it("rejects foreign, wrong-request, stale and non-held replacement identities", async () => {
    const a = await fixture(1), b = await fixture(2);
    const held = await createArhHold(a.token, holdRequest(a, "09:00", "09:45"));
    const replacement = replacementOf(held);
    const variants = [
      { ...replacement, requestId: randomUUID() },
      { ...replacement, reservationId: "unknown-reservation" },
      { ...replacement, revision: held.revision + 1 },
    ];
    for (const invalid of variants) {
      const response = await call(a, { ...payload(a.connectionId), replacement: invalid });
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({ error: "replacement_unavailable" });
    }
    const foreign = await call(b, { ...payload(b.connectionId), replacement });
    expect(foreign.status).toBe(409);
    expect(await foreign.json()).toEqual({ error: "replacement_unavailable" });

    const confirmed = await confirmArhHold(a.token, {
      connectionId: a.connectionId, ...replacement, commandId: randomUUID(), revision: 4,
    });
    expect((await call(a, { ...payload(a.connectionId), replacement: replacementOf(confirmed) })).status).toBe(409);
    const next = await createArhHold(a.token, holdRequest(a, "09:45", "10:30"));
    const released = await releaseArhHold(a.token, {
      connectionId: a.connectionId, ...replacementOf(next), commandId: randomUUID(), revision: 4,
    });
    expect((await call(a, { ...payload(a.connectionId), replacement: replacementOf(released) })).status).toBe(409);
    expect(await prisma.appointment.count({ where: { companyId: a.companyId } })).toBe(2);
    expect(await prisma.appointment.count({ where: { companyId: b.companyId } })).toBe(0);
  });

  it("keeps exact original operation order and rejects changed operations and preview metadata on mutations", async () => {
    const a = await fixture(1);
    const input = holdRequest(a, "09:00", "10:30");
    const secondOperation = { ...op, operationId: "line-2" };
    input.availability.operations = [op, secondOperation];
    // Independent lines were explicitly booked in the opposite order.
    input.route.segments = [
      { ...input.route.segments[0], operationId: "line-2", start: at("09:00"), end: at("09:45") },
      { ...input.route.segments[0], operationId: "line-1", start: at("09:45"), end: at("10:30") },
    ];
    const held = await createArhHold(a.token, input);
    const replacement = replacementOf(held);
    const response = await call(a, { ...input.availability, replacement });
    expect(response.status).toBe(200);
    const result = await response.json();
    expect(result.routes[0].start).toBe(at("09:15"));
    expect(result.routes[0].segments.map((segment: { operationId: string }) => segment.operationId)).toEqual(["line-2", "line-1"]);
    const changed = await call(a, {
      ...input.availability, replacement,
      operations: [{ ...op, durationMinutes: 60 }, secondOperation],
    });
    expect(changed.status).toBe(409);
    expect(await changed.json()).toEqual({ error: "operation_set_changed" });
    expect((await call(a, { ...input.availability, replacement: { ...replacement, appointmentIds: [] } })).status).toBe(400);
    expect((await call(a, { ...input.availability, replacement, to: "2099-01-01T00:00:00Z" })).status).toBe(400);
    const previewOnly = { ...input, availability: { ...input.availability, replacement } };
    await expect(createArhHold(a.token, previewOnly)).rejects.toMatchObject({ code: "invalid_request" });
    await expect(rebookArhHold(a.token, {
      ...previewOnly, reservationId: held.reservationId, commandId: randomUUID(), revision: 4, route: result.routes[0],
    })).rejects.toMatchObject({ code: "invalid_request" });
    expect(await getArhReservation(a.token, { reservationId: held.reservationId })).toEqual(held);
    expect(await prisma.arhReservationCommand.count({ where: { companyId: a.companyId } })).toBe(0);
  });
});

