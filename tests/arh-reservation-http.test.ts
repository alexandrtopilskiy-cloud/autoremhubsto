import { afterEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/db";
import { registerCompany } from "@/lib/services/accounts";
import { generateArhToken, hashArhToken } from "@/lib/services/arh-connection";
import { GET as byRequest, POST as create } from "@/app/api/integrations/v1/reservations/route";
import { GET as byId } from "@/app/api/integrations/v1/reservations/[reservationId]/route";
import { POST as confirm } from "@/app/api/integrations/v1/reservations/[reservationId]/confirm/route";
import { POST as release } from "@/app/api/integrations/v1/reservations/[reservationId]/release/route";
import { POST as rebook } from "@/app/api/integrations/v1/reservations/[reservationId]/rebook/route";

const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
const at = (time: string) => tomorrow + "T" + time + ":00.000Z";
const base = "https://example.test/api/integrations/v1/reservations";

async function fixture(n: number) {
  const { company } = await registerCompany({
    companyName: "API workshop " + n, name: "Owner",
    email: "reservation-api" + n + "@example.test", password: "password123",
  });
  const companyId = company.id;
  await prisma.company.update({ where: { id: companyId }, data: { utcOffset: 0, dayStart: 540, dayEnd: 720 } });
  const token = generateArhToken(), connectionId = randomUUID();
  await prisma.arhConnection.create({ data: {
    companyId, connectionId, remoteOrganizationId: String(n), incomingTokenHash: hashArhToken(token),
    outgoingToken: "unused-test-value", active: true,
  } });
  const post = await prisma.workplace.findFirstOrThrow({ where: { companyId }, orderBy: { position: "asc" } });
  const group = await prisma.workGroup.create({ data: { companyId, name: "Кузов" } });
  await prisma.workplaceCapability.create({ data: { companyId, workplaceId: post.id, workGroupId: group.id } });
  await prisma.arhWorkGroupMapping.create({ data: { companyId, remoteGroupCode: "LG", remoteGroupName: "Кузов", workGroupId: group.id } });
  const input = {
    requestId: randomUUID(), commandId: randomUUID(), revision: 1,
    availability: {
      connectionId, from: at("09:00"), to: at("12:00"), limit: 3,
      operations: [{ operationId: "line-1", workTypeId: "123", groupCode: "LG", groupName: "Кузов", durationMinutes: 45, dependsOn: [] }],
    },
    route: { start: at("09:00"), end: at("09:45"), segments: [
      { operationId: "line-1", workplaceId: post.id, start: at("09:00"), end: at("09:45"), durationMinutes: 45, reservedMinutes: 45 },
    ] },
  };
  return { companyId, connectionId, token, input };
}

function enable() {
  vi.stubEnv("STO_ARH_RESERVATION_WRITES", "1");
}

function post(token: string, body: unknown, path = "", headers: Record<string, string> = {}) {
  return new Request(base + path, {
    method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

function get(token: string, path: string) {
  return new Request(base + path, { headers: { authorization: "Bearer " + token } });
}

function context(reservationId: string) {
  return { params: Promise.resolve({ reservationId }) };
}

async function body(response: Response, status: number) {
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store");
  return response.json();
}

afterEach(() => { vi.unstubAllEnvs(); });

describe("gated reservation HTTP contract", () => {
  it("fails closed until the environment is enabled, then supports all authorized connections", async () => {
    const a = await fixture(1), b = await fixture(2);
    vi.stubEnv("STO_ARH_RESERVATION_WRITES", undefined);
    expect(await body(await create(post(a.token, a.input)), 503)).toEqual({ error: "reservations_disabled" });
    vi.stubEnv("STO_ARH_RESERVATION_WRITES", "true");
    expect(await body(await create(post(b.token, b.input)), 503)).toEqual({ error: "reservations_disabled" });
    expect(await prisma.arhReservation.count()).toBe(0);
    expect(await prisma.appointment.count()).toBe(0);
    enable();
    expect(await body(await create(post(a.token, a.input)), 200)).toMatchObject({ state: "HELD", connectionId: a.connectionId });
    expect(await body(await create(post(b.token, b.input)), 200)).toMatchObject({ state: "HELD", connectionId: b.connectionId });
    expect(await prisma.arhReservation.count()).toBe(2);
  });

  it("creates, retrieves by request ID and reservation ID, rebooks, confirms and reads with writes switched off", async () => {
    const a = await fixture(1);
    enable();
    const held = await body(await create(post(a.token, a.input)), 200);
    expect(held).toMatchObject({ version: 1, connectionId: a.connectionId, requestId: a.input.requestId, state: "HELD", revision: 1 });
    expect(await body(await create(post(a.token, a.input)), 200)).toEqual(held);
    expect(await body(await byRequest(get(a.token, "?requestId=" + a.input.requestId)), 200)).toEqual(held);
    expect(await body(await byId(get(a.token, "/" + held.reservationId), context(held.reservationId)), 200)).toEqual(held);
    const original = await prisma.appointment.findFirstOrThrow({ where: { companyId: a.companyId } });
    const moved = structuredClone(a.input);
    moved.commandId = randomUUID();
    moved.revision = 2;
    moved.route.start = moved.route.segments[0].start = at("09:15");
    moved.route.end = moved.route.segments[0].end = at("10:00");
    const path = "/" + held.reservationId;
    const updated = await body(await rebook(post(a.token, moved, path + "/rebook"), context(held.reservationId)), 200);
    expect(updated).toEqual({ ...held, revision: 2, route: moved.route });
    expect(await body(await rebook(post(a.token, moved, path + "/rebook"), context(held.reservationId)), 200)).toEqual(updated);
    expect(await prisma.appointment.findUniqueOrThrow({ where: { id: original.id } })).toMatchObject({
      startAt: new Date(at("09:15")), endAt: new Date(at("10:00")), stage: "NEW",
    });
    const command = { connectionId: a.connectionId, requestId: a.input.requestId, commandId: randomUUID(), revision: 3 };
    const booked = await body(await confirm(post(a.token, command, path + "/confirm"), context(held.reservationId)), 200);
    expect(booked).toEqual({ ...updated, state: "CONFIRMED", revision: 3 });
    expect(await body(await confirm(post(a.token, command, path + "/confirm"), context(held.reservationId)), 200)).toEqual(booked);
    expect(JSON.stringify(booked)).not.toContain(original.id);
    expect(JSON.stringify(booked)).not.toContain("contactPhone");
    vi.stubEnv("STO_ARH_RESERVATION_WRITES", "0");
    expect(await body(await byRequest(get(a.token, "?requestId=" + a.input.requestId)), 200)).toEqual(booked);
    expect(await body(await release(post(a.token, { ...command, revision: 4, commandId: randomUUID() }, path + "/release"), context(held.reservationId)), 503))
      .toEqual({ error: "reservations_disabled" });
    expect(await prisma.appointment.count()).toBe(1);
  });

  it("returns actionable conflicts, releases capacity with history and replays the release", async () => {
    const a = await fixture(1);
    enable();
    const held = await body(await create(post(a.token, a.input)), 200);
    const next = { ...a.input, requestId: randomUUID(), commandId: randomUUID() };
    expect(await body(await create(post(a.token, next)), 409)).toEqual({ error: "slot_conflict", operationId: "line-1" });
    const command = { connectionId: a.connectionId, requestId: a.input.requestId, commandId: randomUUID(), revision: 2 };
    const path = "/" + held.reservationId + "/release";
    const released = await body(await release(post(a.token, command, path), context(held.reservationId)), 200);
    expect(released).toEqual({ ...held, state: "RELEASED", revision: 2 });
    expect(await body(await release(post(a.token, command, path), context(held.reservationId)), 200)).toEqual(released);
    expect(await body(await release(post(a.token, { ...command, revision: 3 }, path), context(held.reservationId)), 409))
      .toEqual({ error: "idempotency_conflict" });
    expect(await body(await byId(get(a.token, "/" + held.reservationId), context(held.reservationId)), 200)).toEqual(released);
    expect(await body(await byRequest(get(a.token, "?requestId=" + held.requestId)), 200)).toEqual(released);
    const reopen = { ...a.input, commandId: randomUUID(), revision: 3 };
    expect(await body(await create(post(a.token, { ...reopen, revision: 2 })), 409)).toEqual({ error: "stale_revision" });
    const second = await body(await create(post(a.token, reopen)), 200);
    expect(second).toMatchObject({ requestId: held.requestId, state: "HELD", revision: 3 });
    expect(second.reservationId).not.toBe(held.reservationId);
    expect(await body(await byRequest(get(a.token, "?requestId=" + held.requestId)), 200)).toEqual(second);
    expect(await body(await byId(get(a.token, "/" + held.reservationId), context(held.reservationId)), 200)).toEqual(released);
    expect(await body(await release(post(a.token, command, path), context(held.reservationId)), 200)).toEqual(released);
    expect(await body(await create(post(a.token, next)), 409)).toEqual({ error: "slot_conflict", operationId: "line-1" });
    expect(await prisma.appointment.count({ where: { stage: "CANCELLED" } })).toBe(1);
    expect(await prisma.appointment.count({ where: { stage: "NEW" } })).toBe(1);
  });

  it("scopes every lookup and mutation to the authenticated connection and denies revoked credentials", async () => {
    const a = await fixture(1), b = await fixture(2);
    enable();
    const held = await body(await create(post(a.token, a.input)), 200);
    const path = "/" + held.reservationId;
    expect(await body(await byId(get(b.token, path), context(held.reservationId)), 404)).toEqual({ error: "reservation_not_found" });
    expect(await body(await byRequest(get(b.token, "?requestId=" + a.input.requestId)), 404)).toEqual({ error: "reservation_not_found" });
    const command = { connectionId: b.connectionId, requestId: a.input.requestId, commandId: randomUUID(), revision: 2 };
    expect(await body(await release(post(b.token, command, path + "/release"), context(held.reservationId)), 404)).toEqual({ error: "reservation_not_found" });
    expect(await body(await create(post(b.token, a.input)), 401)).toEqual({ error: "unauthorized" });
    expect(await body(await byId(get(generateArhToken(), path), context(held.reservationId)), 401)).toEqual({ error: "unauthorized" });
    await prisma.arhConnection.update({ where: { companyId: a.companyId }, data: { active: false, revokedAt: new Date() } });
    expect(await body(await byId(get(a.token, path), context(held.reservationId)), 401)).toEqual({ error: "unauthorized" });
  });

  it("rejects unexpected fields, malformed JSON, missing JSON type, ambiguous lookup and oversized streamed bodies", async () => {
    const a = await fixture(1);
    enable();
    expect(await body(await create(post(a.token, { ...a.input, companyId: "foreign" })), 400)).toEqual({ error: "invalid_request" });
    expect(await body(await create(post(a.token, a.input, "", { "content-type": "text/plain" })), 400)).toEqual({ error: "invalid_request" });
    const malformed = new Request(base, { method: "POST", headers: { authorization: "Bearer " + a.token, "content-type": "application/json" }, body: "{" });
    expect(await body(await create(malformed), 400)).toEqual({ error: "invalid_request" });
    expect(await body(await create(post(a.token, {}, "", { "content-length": "65537" })), 413)).toEqual({ error: "payload_too_large" });
    expect(await body(await create(post(a.token, { text: "x".repeat(70_000) })), 413)).toEqual({ error: "payload_too_large" });
    expect(await body(await byRequest(get(a.token, "?requestId=" + a.input.requestId + "&requestId=" + a.input.requestId)), 400)).toEqual({ error: "invalid_request" });
    expect(await body(await byRequest(get(a.token, "")), 400)).toEqual({ error: "invalid_request" });
    const held = await body(await create(post(a.token, a.input)), 200);
    const command = { connectionId: a.connectionId, requestId: a.input.requestId, commandId: randomUUID(), revision: 2, reservationId: held.reservationId };
    expect(await body(await confirm(post(a.token, command, "/" + held.reservationId + "/confirm"), context(held.reservationId)), 400))
      .toEqual({ error: "invalid_request" });
    expect(await prisma.arhReservationCommand.count()).toBe(0);
  });

  it("is inaccessible in local runtime and sanitizes inconsistent storage failures", async () => {
    const a = await fixture(1);
    enable();
    const held = await body(await create(post(a.token, a.input)), 200);
    vi.stubEnv("STO_LOCAL_RUNTIME", "1");
    expect(await body(await create(post(a.token, a.input)), 404)).toEqual({ error: "not_available" });
    expect(await body(await byId(get(a.token, "/" + held.reservationId), context(held.reservationId)), 404)).toEqual({ error: "not_available" });
    vi.stubEnv("STO_LOCAL_RUNTIME", "0");
    // Simulate inconsistent metadata (not a permitted service transition).
    await prisma.arhReservation.update({ where: { id: held.reservationId }, data: { state: "CONFIRMED" } });
    expect(await body(await byId(get(a.token, "/" + held.reservationId), context(held.reservationId)), 503)).toEqual({ error: "reservation_unavailable" });
  });
});
