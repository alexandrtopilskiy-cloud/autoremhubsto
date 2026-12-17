import { describe, expect, it } from "vitest";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { prisma } from "@/lib/db";
import { registerCompany } from "@/lib/services/accounts";
import { authenticateArhToken, generateArhToken, hashArhToken } from "@/lib/services/arh-connection";
import { availabilityInput, getArhAvailability } from "@/lib/services/arh-availability";
import { createArhHold } from "@/lib/services/arh-reservation";
import { createAppointment } from "@/lib/services/appointments";

const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
const at = (time: string) => tomorrow + "T" + time + ":00.000Z";

async function fixture(n: number) {
  const { company, user } = await registerCompany({
    companyName: "Hold workshop " + n, name: "Owner",
    email: "hold" + n + "@example.test", password: "password123",
  });
  const companyId = company.id;
  await prisma.company.update({ where: { id: companyId }, data: { utcOffset: 0, dayStart: 540, dayEnd: 720 } });
  const token = generateArhToken(), connectionId = randomUUID();
  await prisma.arhConnection.create({ data: {
    companyId, connectionId, remoteOrganizationId: String(n),
    incomingTokenHash: hashArhToken(token), outgoingToken: "unused-test-value", active: true,
  } });
  const [first, second] = await prisma.workplace.findMany({ where: { companyId }, orderBy: { position: "asc" } });
  const one = await prisma.workGroup.create({ data: { companyId, name: "Кузов" } });
  const two = await prisma.workGroup.create({ data: { companyId, name: "Двигатель" } });
  await prisma.workplaceCapability.createMany({ data: [
    { companyId, workplaceId: first.id, workGroupId: one.id },
    { companyId, workplaceId: second.id, workGroupId: two.id },
  ] });
  await prisma.arhWorkGroupMapping.createMany({ data: [
    { companyId, remoteGroupCode: "LG", remoteGroupName: "Кузов", workGroupId: one.id },
    { companyId, remoteGroupCode: "LG", remoteGroupName: "Двигатель", workGroupId: two.id },
  ] });
  const master = await prisma.membership.findUniqueOrThrow({ where: { userId_companyId: { userId: user.id, companyId } } });
  const input = {
    requestId: randomUUID(), commandId: randomUUID(), revision: 3,
    availability: {
      connectionId, from: at("09:00"), to: at("12:00"), limit: 3,
      operations: [
        { operationId: "line-1", workTypeId: "123", groupCode: "LG", groupName: "Кузов", durationMinutes: 31, dependsOn: [] as string[] },
        { operationId: "line-2", workTypeId: "124", groupCode: "LG", groupName: "Двигатель", durationMinutes: 45, dependsOn: ["line-1"] },
      ],
    },
    route: {
      start: at("09:00"), end: at("10:30"),
      segments: [
        { operationId: "line-1", workplaceId: first.id, start: at("09:00"), end: at("09:45"), durationMinutes: 31, reservedMinutes: 45 },
        { operationId: "line-2", workplaceId: second.id, start: at("09:45"), end: at("10:30"), durationMinutes: 45, reservedMinutes: 45 },
      ],
    },
  };
  return { companyId, connectionId, token, input, first, second, one, two, master };
}

describe("dormant atomic ARH hold foundation", () => {
  it("creates every calendar entry and identity, blocks availability and replays exactly", async () => {
    const a = await fixture(1);
    const result = await createArhHold(a.token, a.input);
    expect(result).toMatchObject({
      requestId: a.input.requestId, connectionId: a.connectionId, revision: 3, state: "HELD", route: a.input.route,
    });
    const row = await prisma.arhReservation.findUniqueOrThrow({
      where: { id: result.reservationId },
      include: { segments: { orderBy: { ordinal: "asc" }, include: { appointment: true } } },
    });
    expect(row.segments.map(s => ({
      operation: s.operationId, workplaceId: s.appointment.workplaceId,
      start: s.appointment.startAt.toISOString(), end: s.appointment.endAt.toISOString(),
      stage: s.appointment.stage, reason: s.appointment.reason,
    }))).toEqual(a.input.route.segments.map(s => ({
      operation: s.operationId, workplaceId: s.workplaceId, start: s.start, end: s.end,
      stage: "NEW", reason: "зарезервировано ARH",
    })));
    expect(row.segments.every(s => s.appointment.clientId === null && s.appointment.vehicleId === null)).toBe(true);
    expect(await createArhHold(a.token, a.input)).toEqual(result);
    expect(await prisma.arhReservation.count({ where: { companyId: a.companyId } })).toBe(1);
    expect(await prisma.appointment.count({ where: { companyId: a.companyId } })).toBe(2);

    const context = await authenticateArhToken(a.token);
    const preview = await getArhAvailability(context!, a.token, availabilityInput.parse(a.input.availability));
    expect(preview.routes[0].start).toBe(at("09:45"));
    await expect(createAppointment(a.companyId, {
      workplaceId: a.first.id, date: tomorrow, start: "09:15", end: "09:30", contactName: "Local client",
    })).rejects.toThrow();
    await expect(createArhHold(a.token, { ...a.input, revision: 4 })).rejects.toMatchObject({ code: "idempotency_conflict" });
    await expect(createArhHold(a.token, { ...a.input, commandId: randomUUID(), revision: 4 })).rejects.toMatchObject({ code: "reservation_exists" });
  });

  it("rejects a conflict on the last segment without holding the first", async () => {
    const a = await fixture(1);
    await prisma.appointment.create({ data: {
      companyId: a.companyId, workplaceId: a.second.id, startAt: new Date(at("10:00")), endAt: new Date(at("11:00")),
    } });
    await expect(createArhHold(a.token, a.input)).rejects.toMatchObject({ code: "slot_conflict", operationId: "line-2" });
    expect(await prisma.appointment.count({ where: { companyId: a.companyId } })).toBe(1);
    expect(await prisma.arhReservation.count()).toBe(0);
    expect(await prisma.arhReservationSegment.count()).toBe(0);
  });

  it("serializes two competing requests and concurrent identical replays", async () => {
    const a = await fixture(1);
    const results = await Promise.allSettled([
      createArhHold(a.token, a.input),
      createArhHold(a.token, { ...a.input, requestId: randomUUID(), commandId: randomUUID() }),
    ]);
    const success = results.filter(r => r.status === "fulfilled");
    expect(success).toHaveLength(1);
    expect(results.filter(r => r.status === "rejected")[0]).toMatchObject({ reason: { code: "slot_conflict" } });
    expect(await prisma.arhReservation.count()).toBe(1);
    expect(await prisma.appointment.count({ where: { companyId: a.companyId } })).toBe(2);

    const b = await fixture(2);
    const replay = await Promise.all([createArhHold(b.token, b.input), createArhHold(b.token, b.input)]);
    expect(replay[0]).toEqual(replay[1]);
    expect(await prisma.arhReservation.count({ where: { companyId: b.companyId } })).toBe(1);
    expect(await prisma.appointment.count({ where: { companyId: b.companyId } })).toBe(2);
  });

  it("rechecks mappings, active post, foreign post, complete order and duration", async () => {
    const a = await fixture(1), b = await fixture(2);
    const foreign = structuredClone(a.input);
    foreign.route.segments[0].workplaceId = b.first.id;
    await expect(createArhHold(a.token, foreign)).rejects.toMatchObject({ code: "no_capable_post" });
    const short = structuredClone(a.input);
    short.route.segments[0].durationMinutes = 15;
    await expect(createArhHold(a.token, short)).rejects.toMatchObject({ code: "invalid_route" });
    const overlap = structuredClone(a.input);
    overlap.route.segments[1].start = at("09:30");
    overlap.route.segments[1].end = at("10:15");
    overlap.route.end = at("10:15");
    await expect(createArhHold(a.token, overlap)).rejects.toMatchObject({ code: "invalid_route" });
    const incomplete = structuredClone(a.input);
    incomplete.route.segments.pop();
    await expect(createArhHold(a.token, incomplete)).rejects.toMatchObject({ code: "invalid_route" });
    await prisma.arhWorkMapping.create({ data: { companyId: a.companyId, remoteWorkTypeId: "123", workGroupId: a.two.id } });
    await expect(createArhHold(a.token, a.input)).rejects.toMatchObject({ code: "no_capable_post", operationId: "line-1" });
    await prisma.arhWorkMapping.deleteMany({ where: { companyId: a.companyId } });
    await prisma.workplace.update({ where: { id: a.first.id }, data: { active: false } });
    await expect(createArhHold(a.token, a.input)).rejects.toMatchObject({ code: "no_capable_post" });
    expect(await prisma.arhReservation.count()).toBe(0);
    expect(await prisma.appointment.count()).toBe(0);
  });

  it("rejects other tenant tokens, revoked connections and any existing PC pairing or desktop state", async () => {
    const a = await fixture(1), b = await fixture(2);
    await expect(createArhHold(b.token, a.input)).rejects.toMatchObject({ code: "unauthorized" });
    await prisma.offlineDesktopSync.create({ data: { companyId: a.companyId, deviceId: "test-device", leaseUntil: new Date(Date.now() + 60_000) } });
    await expect(createArhHold(a.token, a.input)).rejects.toMatchObject({ code: "station_unavailable" });
    await prisma.offlineDesktopSync.delete({ where: { companyId: a.companyId } });
    await prisma.offlineReserve.create({ data: { companyId: a.companyId, masterMembershipId: a.master.id, phase: "ONLINE" } });
    const publicKey = generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "der" }).toString("base64url");
    await prisma.offlineWorkstation.create({ data: { companyId: a.companyId, name: "PC", pairedAt: new Date(), publicKey } });
    await expect(createArhHold(a.token, a.input)).rejects.toMatchObject({ code: "station_unavailable" });
    await prisma.arhConnection.update({ where: { companyId: b.companyId }, data: { active: false, revokedAt: new Date() } });
    await expect(createArhHold(b.token, b.input)).rejects.toMatchObject({ code: "unauthorized" });
    expect(await prisma.arhReservation.count()).toBe(0);
  });

  it("prevents legacy direct edits and deletion of linked entries while leaving ordinary entries writable", async () => {
    const a = await fixture(1);
    await createArhHold(a.token, a.input);
    const linked = await prisma.arhReservationSegment.findFirstOrThrow({ where: { companyId: a.companyId } });
    await expect(prisma.appointment.update({ where: { id: linked.appointmentId }, data: { stage: "CANCELLED" } })).rejects.toThrow();
    await expect(prisma.appointment.delete({ where: { id: linked.appointmentId } })).rejects.toThrow();
    const ordinary = await prisma.appointment.create({ data: {
      companyId: a.companyId, workplaceId: a.first.id, startAt: new Date(at("11:00")), endAt: new Date(at("11:30")),
    } });
    await expect(prisma.appointment.update({ where: { id: ordinary.id }, data: { stage: "CANCELLED" } })).resolves.toMatchObject({ stage: "CANCELLED" });
    await expect(prisma.appointment.delete({ where: { id: ordinary.id } })).resolves.toMatchObject({ id: ordinary.id });
    expect(await prisma.appointment.count({ where: { companyId: a.companyId } })).toBe(2);
  });
});
