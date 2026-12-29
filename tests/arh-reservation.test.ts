import { describe, expect, it, vi } from "vitest";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { prisma } from "@/lib/db";
import { registerCompany } from "@/lib/services/accounts";
import { authenticateArhToken, generateArhToken, hashArhToken } from "@/lib/services/arh-connection";
import { availabilityInput, getArhAvailability } from "@/lib/services/arh-availability";
import { confirmArhHold, createArhHold, getArhReservation, rebookArhHold, releaseArhHold } from "@/lib/services/arh-reservation";
import { createAppointment, createOrderFromAppointment, rescheduleAppointment, setAppointmentStage, updateAppointment } from "@/lib/services/appointments";
import { applyArhProduction, checkArhProductionReadiness, saveArhProductionLocal } from "@/lib/services/arh-production";
import { unpostOrder, addPayment, getOrder } from "@/lib/services/orders";
import { listScheduleAppointments, displayedAppointmentStage } from "@/lib/services/appointments";
import { ARH_MANAGED_APPOINTMENT } from "@/lib/errors";
import { run } from "@/lib/actions";
import { issueWorkstationCode, setOfflineMaster, revokeWorkstation } from "@/lib/services/offline-reserve";
import { desktopFormat, readReplica, replicaFormat } from "@/lib/services/offline-replica";
import { ARH_REPLICA_UNSUPPORTED } from "@/lib/services/arh-offline-fence";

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

function transition(a: Awaited<ReturnType<typeof fixture>>, reservationId: string) {
  return {
    connectionId: a.connectionId, requestId: a.input.requestId, reservationId,
    commandId: randomUUID(), revision: a.input.revision + 1,
  };
}

describe("ARH calendar entries are read-only for local users", () => {
  it.each(["HELD", "CONFIRMED", "RELEASED"] as const)("rejects local move, resize, copy, form edit and status changes in %s", async state => {
    const a = await fixture(1);
    const hold = await createArhHold(a.token, a.input);
    if (state === "CONFIRMED") await confirmArhHold(a.token, transition(a, hold.reservationId));
    if (state === "RELEASED") await releaseArhHold(a.token, transition(a, hold.reservationId));
    const before = await prisma.appointment.findMany({ where: { companyId: a.companyId }, orderBy: { id: "asc" } });
    // The database fence remains an independent last resort; even a
    // mutation bypassing the service is translated to a user-facing error.
    expect(await run(() => prisma.appointment.update({
      where: { id: before[0].id }, data: { endAt: new Date(before[0].endAt.valueOf() + 60_000) },
    }))).toEqual({ error: ARH_MANAGED_APPOINTMENT });
    for (const appointment of before) {
      const previous = { workplaceId: appointment.workplaceId, startAt: appointment.startAt.toISOString(), endAt: appointment.endAt.toISOString() };
      const move = { workplaceId: a.second.id, startAt: at("10:30"), endAt: at("11:15"), previous };
      const resize = { ...previous, endAt: new Date(appointment.endAt.valueOf() + 15 * 60_000).toISOString(), previous };
      for (const change of [
        () => rescheduleAppointment(a.companyId, appointment.id, move, true),
        () => rescheduleAppointment(a.companyId, appointment.id, resize, true),
        () => rescheduleAppointment(a.companyId, appointment.id, move, true, true),
        () => updateAppointment(a.companyId, appointment.id, { workplaceId: a.second.id, date: tomorrow, start: "10:30", end: "11:15", contactName: "Local" }),
        () => setAppointmentStage(a.companyId, appointment.id, "CANCELLED"),
        () => createOrderFromAppointment(a.companyId, appointment.id),
      ]) {
        expect(await run(change)).toEqual({ error: ARH_MANAGED_APPOINTMENT });
      }
    }
    expect(await prisma.appointment.findMany({ where: { companyId: a.companyId }, orderBy: { id: "asc" } })).toEqual(before);
    expect(await getArhReservation(a.token, { reservationId: hold.reservationId })).toMatchObject({ state });
  });
});

describe("dormant ARH hold lifecycle", () => {
  it("confirms all existing slots in place and replays without allocating anything new", async () => {
    const a = await fixture(1);
    const hold = await createArhHold(a.token, a.input);
    const before = await prisma.appointment.findMany({ where: { companyId: a.companyId }, orderBy: { id: "asc" } });
    // The label/stage alone must never authorize this mutation.
    await expect(prisma.appointment.update({
      where: { id: before[0].id }, data: { stage: "CONFIRMED", reason: "запись ARH" },
    })).rejects.toThrow();
    const command = transition(a, hold.reservationId);
    const result = await confirmArhHold(a.token, command);
    expect(result).toEqual({ ...hold, state: "CONFIRMED", revision: 4 });
    expect(await confirmArhHold(a.token, command)).toEqual(result);
    expect(await prisma.appointment.findMany({ where: { companyId: a.companyId }, orderBy: { id: "asc" } }))
      .toEqual(before.map(appt => ({ ...appt, stage: "CONFIRMED", reason: "запись ARH" })));
    expect(await prisma.arhReservationCommand.count()).toBe(1);
    await expect(confirmArhHold(a.token, { ...command, revision: 5 })).rejects.toMatchObject({ code: "idempotency_conflict" });
    await expect(releaseArhHold(a.token, command)).rejects.toMatchObject({ code: "idempotency_conflict" });
    await expect(releaseArhHold(a.token, { ...command, revision: 5, commandId: randomUUID() }))
      .rejects.toMatchObject({ code: "reservation_state_conflict" });
    await expect(createArhHold(a.token, a.input)).rejects.toMatchObject({ code: "reservation_state_conflict" });
    await expect(prisma.appointment.update({
      where: { id: before[0].id }, data: { stage: "CANCELLED" },
    })).rejects.toThrow();
    await expect(createAppointment(a.companyId, {
      workplaceId: a.first.id, date: tomorrow, start: "09:15", end: "09:30", contactName: "Local client",
    })).rejects.toThrow();
  });

  it("releases the complete hold, frees capacity, preserves history and cannot resurrect the hold", async () => {
    const a = await fixture(1);
    const hold = await createArhHold(a.token, a.input);
    const command = transition(a, hold.reservationId);
    const result = await releaseArhHold(a.token, command);
    expect(result).toEqual({ ...hold, state: "RELEASED", revision: 4 });
    expect(await releaseArhHold(a.token, command)).toEqual(result);
    const appointments = await prisma.appointment.findMany({ where: { companyId: a.companyId } });
    expect(appointments).toHaveLength(2);
    expect(appointments.every(appt => appt.stage === "CANCELLED" && appt.reason === "резерв ARH снят")).toBe(true);
    expect(await prisma.arhReservationSegment.count()).toBe(2);
    await expect(prisma.appointment.delete({ where: { id: appointments[0].id } })).rejects.toThrow();
    const context = await authenticateArhToken(a.token);
    const preview = await getArhAvailability(context!, a.token, availabilityInput.parse(a.input.availability));
    expect(preview.routes[0].start).toBe(at("09:00"));
    await expect(createArhHold(a.token, a.input)).rejects.toMatchObject({ code: "reservation_state_conflict" });
    await expect(createArhHold(a.token, { ...a.input, commandId: command.commandId, requestId: randomUUID() }))
      .rejects.toMatchObject({ code: "idempotency_conflict" });
    await expect(confirmArhHold(a.token, { ...command, revision: 5, commandId: randomUUID() }))
      .rejects.toMatchObject({ code: "reservation_state_conflict" });
    await expect(createArhHold(a.token, { ...a.input, commandId: randomUUID(), requestId: randomUUID() }))
      .resolves.toMatchObject({ state: "HELD" });
  });


  it("starts a fresh cycle only after release with a strictly newer revision and keeps exact historical lookups", async () => {
    const a = await fixture(1);
    const hold = await createArhHold(a.token, a.input);
    const release = transition(a, hold.reservationId);
    const released = await releaseArhHold(a.token, release);
    expect(await getArhReservation(a.token, { requestId: a.input.requestId })).toEqual(released);
    for (const revision of [3, 4]) {
      await expect(createArhHold(a.token, { ...a.input, commandId: randomUUID(), revision }))
        .rejects.toMatchObject({ code: "stale_revision" });
    }
    const next = { ...a.input, commandId: randomUUID(), revision: 5 };
    const reopened = await createArhHold(a.token, next);
    expect(reopened).toMatchObject({ requestId: hold.requestId, revision: 5, state: "HELD" });
    expect(reopened.reservationId).not.toBe(hold.reservationId);
    expect(await createArhHold(a.token, next)).toEqual(reopened);
    expect(await getArhReservation(a.token, { requestId: a.input.requestId })).toEqual(reopened);
    expect(await getArhReservation(a.token, { reservationId: hold.reservationId })).toEqual(released);
    expect(await releaseArhHold(a.token, release)).toEqual(released);
    await expect(createArhHold(a.token, a.input)).rejects.toMatchObject({ code: "reservation_state_conflict" });
    await expect(confirmArhHold(a.token, { ...release, revision: 6, commandId: randomUUID() }))
      .rejects.toMatchObject({ code: "reservation_state_conflict" });
    await expect(rebookArhHold(a.token, { ...next, reservationId: hold.reservationId, revision: 6, commandId: randomUUID() }))
      .rejects.toMatchObject({ code: "reservation_state_conflict" });
    await expect(createArhHold(a.token, { ...next, commandId: randomUUID(), revision: 6 }))
      .rejects.toMatchObject({ code: "reservation_exists" });

    expect(await prisma.arhReservation.count({ where: { companyId: a.companyId, requestId: hold.requestId } })).toBe(2);
    expect(await prisma.appointment.count({ where: { companyId: a.companyId, stage: "CANCELLED" } })).toBe(2);
    expect(await prisma.appointment.count({ where: { companyId: a.companyId, stage: "NEW" } })).toBe(2);

    // Database invariant, independently of the service's schedule lock.
    await expect(prisma.arhReservation.create({ data: {
      companyId: a.companyId, connectionId: a.connectionId, requestId: hold.requestId,
      commandId: randomUUID(), requestRevision: 7, payloadHash: "a".repeat(64),
      routeSnapshot: a.input.route, operationsSnapshot: a.input.availability.operations,
    } })).rejects.toThrow();

    const latestRelease = await releaseArhHold(a.token, {
      ...release, reservationId: reopened.reservationId, revision: 6, commandId: randomUUID(),
    });
    expect(await getArhReservation(a.token, { requestId: hold.requestId })).toEqual(latestRelease);
    await expect(createArhHold(a.token, { ...next, revision: 6, commandId: randomUUID() }))
      .rejects.toMatchObject({ code: "stale_revision" });
    expect(await createArhHold(a.token, { ...next, revision: 7, commandId: randomUUID() }))
      .toMatchObject({ state: "HELD", revision: 7 });
  });

  it("serializes concurrent new cycles and prevents another hold after confirmation", async () => {
    const a = await fixture(1);
    const hold = await createArhHold(a.token, a.input);
    await releaseArhHold(a.token, transition(a, hold.reservationId));
    const next = { ...a.input, revision: 5, commandId: randomUUID() };
    const results = await Promise.allSettled([
      createArhHold(a.token, next),
      createArhHold(a.token, { ...next, commandId: randomUUID() }),
    ]);
    const successes = results.filter(r => r.status === "fulfilled");
    expect(successes).toHaveLength(1);
    expect(results.filter(r => r.status === "rejected")[0]).toMatchObject({ reason: { code: "reservation_exists" } });
    const latest = await getArhReservation(a.token, { requestId: hold.requestId });
    const confirmed = await confirmArhHold(a.token, {
      ...transition(a, latest.reservationId), revision: 6, commandId: randomUUID(),
    });
    expect(confirmed).toMatchObject({ state: "CONFIRMED", revision: 6 });
    await expect(createArhHold(a.token, { ...next, revision: 7, commandId: randomUUID() }))
      .rejects.toMatchObject({ code: "reservation_exists" });
    expect(await prisma.arhReservation.count({ where: { companyId: a.companyId } })).toBe(2);
  });

  it("rejects foreign identity, stale revision, initial command reuse and revoked access; blocks desktop enrollment", async () => {
    const a = await fixture(1), b = await fixture(2);
    const hold = await createArhHold(a.token, a.input);
    const command = transition(a, hold.reservationId);
    await expect(confirmArhHold(b.token, command)).rejects.toMatchObject({ code: "unauthorized" });
    await expect(releaseArhHold(b.token, { ...command, connectionId: b.connectionId }))
      .rejects.toMatchObject({ code: "reservation_not_found" });
    await expect(confirmArhHold(a.token, { ...command, reservationId: "unknown" }))
      .rejects.toMatchObject({ code: "reservation_not_found" });
    await expect(confirmArhHold(a.token, { ...command, revision: a.input.revision }))
      .rejects.toMatchObject({ code: "stale_revision" });
    await expect(confirmArhHold(a.token, { ...command, commandId: a.input.commandId }))
      .rejects.toMatchObject({ code: "idempotency_conflict" });
    await expect(prisma.offlineDesktopSync.create({
      data: { companyId: a.companyId, deviceId: "test-device", leaseUntil: new Date(Date.now() + 60_000) },
    })).rejects.toThrow();
    await prisma.arhConnection.update({ where: { companyId: a.companyId }, data: { active: false, revokedAt: new Date() } });
    await expect(confirmArhHold(a.token, command)).rejects.toMatchObject({ code: "unauthorized" });
    expect(await prisma.arhReservationCommand.count()).toBe(0);
    expect(await prisma.arhReservation.findUniqueOrThrow({ where: { id: hold.reservationId } })).toMatchObject({ state: "HELD", requestRevision: 3 });
  });

  it("serializes competing confirm/release commands and identical replays", async () => {
    const a = await fixture(1);
    const hold = await createArhHold(a.token, a.input);
    const command = transition(a, hold.reservationId);
    const results = await Promise.allSettled([
      confirmArhHold(a.token, command),
      releaseArhHold(a.token, { ...command, commandId: randomUUID() }),
    ]);
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter(r => r.status === "rejected")[0]).toMatchObject({ reason: { code: "stale_revision" } });
    const row = await prisma.arhReservation.findUniqueOrThrow({ where: { id: hold.reservationId } });
    const expectedStage = row.state === "CONFIRMED" ? "CONFIRMED" : "CANCELLED";
    expect(await prisma.appointment.count({ where: { companyId: a.companyId, stage: expectedStage } })).toBe(2);
    expect(await prisma.arhReservationCommand.count()).toBe(1);

    const b = await fixture(2);
    const other = await createArhHold(b.token, b.input);
    const replay = transition(b, other.reservationId);
    const confirmed = await Promise.all([confirmArhHold(b.token, replay), confirmArhHold(b.token, replay)]);
    expect(confirmed[0]).toEqual(confirmed[1]);
    expect(await prisma.arhReservationCommand.count()).toBe(2);
  });

  it("rejects a disabled post or legacy overlap on confirmation without any partial transition", async () => {
    const a = await fixture(1);
    const hold = await createArhHold(a.token, a.input);
    const heldRows = await listScheduleAppointments(a.companyId, new Date(at("09:00")), new Date(at("12:00")), { stage: "ARH_HELD" });
    expect(heldRows.length).toBeGreaterThan(0);
    expect(heldRows.every(row => displayedAppointmentStage(row).label === "Зарезервировано" && row.arhClient === "АвтоРемХаб")).toBe(true);
    const command = transition(a, hold.reservationId);
    await prisma.workplace.update({ where: { id: a.second.id }, data: { active: false } });
    await expect(confirmArhHold(a.token, command)).rejects.toMatchObject({ code: "no_capable_post" });
    await prisma.workplace.update({ where: { id: a.second.id }, data: { active: true } });
    // A legacy insert can still bypass the service-level scheduling lock.
    const overlap = await prisma.appointment.create({ data: {
      companyId: a.companyId, workplaceId: a.second.id, startAt: new Date(at("10:00")), endAt: new Date(at("11:00")),
    } });
    await expect(confirmArhHold(a.token, command)).rejects.toMatchObject({ code: "slot_conflict", operationId: "line-2" });
    expect(await prisma.arhReservationCommand.count()).toBe(0);
    expect(await prisma.arhReservation.findUniqueOrThrow({ where: { id: hold.reservationId } })).toMatchObject({ state: "HELD", requestRevision: 3 });
    expect(await prisma.appointment.count({ where: { companyId: a.companyId, stage: "NEW", reason: "зарезервировано ARH" } })).toBe(2);
    await prisma.appointment.delete({ where: { id: overlap.id } });
    await expect(confirmArhHold(a.token, command)).resolves.toMatchObject({ state: "CONFIRMED" });
  });
});


describe("reciprocal ARH / offline enrollment fence", () => {
  it("blocks enrollment, phase changes and both snapshot formats even after release, without blocking another tenant", async () => {
    const a = await fixture(1), b = await fixture(2);
    const hold = await createArhHold(a.token, a.input);
    // Appointing a master is not activation: only the incompatible modes are blocked.
    await setOfflineMaster(a.companyId, a.master.userId, a.master.id);
    await expect(issueWorkstationCode(a.companyId, a.master.userId)).rejects.toThrow(ARH_REPLICA_UNSUPPORTED);
    await expect(prisma.offlineWorkstation.create({ data: {
      companyId: a.companyId, pairingHash: "pending-test-hash", pairingExpiresAt: new Date(Date.now() + 60_000),
    } })).rejects.toThrow();
    await expect(prisma.offlineDesktopSync.create({ data: {
      companyId: a.companyId, deviceId: "test-device", leaseUntil: new Date(Date.now() + 60_000),
    } })).rejects.toThrow();
    await expect(prisma.offlineReserve.update({ where: { companyId: a.companyId }, data: { phase: "OFFLINE" } })).rejects.toThrow();
    await expect(prisma.offlineReserve.update({ where: { companyId: a.companyId }, data: { phase: "SYNCING" } })).rejects.toThrow();
    expect((await prisma.offlineReserve.findUniqueOrThrow({ where: { companyId: a.companyId } })).phase).toBe("ONLINE");
    const result = await releaseArhHold(a.token, transition(a, hold.reservationId));
    expect(result.state).toBe("RELEASED");
    await expect(issueWorkstationCode(a.companyId, a.master.userId)).rejects.toThrow(ARH_REPLICA_UNSUPPORTED);
    for (const format of [replicaFormat, desktopFormat] as const) {
      await expect(prisma.$transaction(tx => readReplica(tx, a.companyId, format))).rejects.toThrow(ARH_REPLICA_UNSUPPORTED);
      await expect(prisma.$transaction(tx => readReplica(tx, b.companyId, format))).resolves.toMatchObject({ companyId: b.companyId, format });
    }
    await setOfflineMaster(b.companyId, b.master.userId, b.master.id);
    await expect(issueWorkstationCode(b.companyId, b.master.userId)).resolves.toHaveProperty("code");
    await revokeWorkstation(b.companyId, b.master.userId);
    await expect(createArhHold(b.token, b.input)).resolves.toMatchObject({ state: "HELD" });
    // Removing an unused master remains possible without touching ARH history.
    await setOfflineMaster(a.companyId, a.master.userId, null);
    expect(await prisma.arhReservation.count({ where: { companyId: a.companyId } })).toBe(1);
  });

  it("guards direct reservation inserts when a valid pending pairing exists", async () => {
    const a = await fixture(1);
    await setOfflineMaster(a.companyId, a.master.userId, a.master.id);
    await issueWorkstationCode(a.companyId, a.master.userId);
    await expect(createArhHold(a.token, a.input)).rejects.toMatchObject({ code: "station_unavailable" });
    await expect(prisma.arhReservation.create({ data: {
      companyId: a.companyId, connectionId: a.connectionId, requestId: a.input.requestId,
      commandId: a.input.commandId, requestRevision: a.input.revision,
      payloadHash: "0".repeat(64), routeSnapshot: a.input.route,
    } })).rejects.toThrow();
    expect(await prisma.arhReservation.count()).toBe(0);
    expect(await prisma.offlineWorkstation.count()).toBe(1);
  });

  it("serializes concurrent issuance of a pairing code and initial hold", async () => {
    const a = await fixture(1);
    await setOfflineMaster(a.companyId, a.master.userId, a.master.id);
    const results = await Promise.allSettled([
      issueWorkstationCode(a.companyId, a.master.userId),
      createArhHold(a.token, a.input),
    ]);
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter(result => result.status === "rejected")).toHaveLength(1);
    const workstations = await prisma.offlineWorkstation.count({ where: { companyId: a.companyId } });
    const reservations = await prisma.arhReservation.count({ where: { companyId: a.companyId } });
    expect(workstations + reservations).toBe(1);
    expect(await prisma.appointment.count({ where: { companyId: a.companyId } })).toBe(reservations * 2);
  });
});


function rebooking(a: Awaited<ReturnType<typeof fixture>>, reservationId: string) {
  const input = structuredClone(a.input);
  return {
    ...input, reservationId, commandId: randomUUID(), revision: input.revision + 1,
    route: {
      start: at("09:15"), end: at("10:45"),
      segments: [
        { ...input.route.segments[0], workplaceId: a.second.id, start: at("09:15"), end: at("10:00") },
        { ...input.route.segments[1], start: at("10:00"), end: at("10:45") },
      ],
    },
  };
}

describe("dormant atomic relocation of an ARH hold", () => {
  it("moves overlapping own slots to another post in place, preserves journal and frees only the old capacity", async () => {
    const a = await fixture(1);
    const hold = await createArhHold(a.token, a.input);
    const before = await prisma.arhReservationSegment.findMany({
      where: { companyId: a.companyId }, orderBy: { ordinal: "asc" },
    });
    const input = rebooking(a, hold.reservationId);
    await prisma.workplaceCapability.create({ data: { companyId: a.companyId, workplaceId: a.second.id, workGroupId: a.one.id } });
    // Before the command exists, even an exact proposed move is forbidden.
    await expect(prisma.appointment.update({
      where: { id: before[0].appointmentId }, data: {
        workplaceId: a.second.id, startAt: new Date(at("09:15")), endAt: new Date(at("10:00")),
      },
    })).rejects.toThrow();
    const moved = await rebookArhHold(a.token, input);
    expect(moved).toEqual({ ...hold, revision: 4, route: input.route });
    expect(await rebookArhHold(a.token, input)).toEqual(moved);
    expect(await prisma.arhReservationSegment.findMany({ where: { companyId: a.companyId }, orderBy: { ordinal: "asc" } })).toEqual(before);
    expect(await prisma.appointment.count({ where: { companyId: a.companyId } })).toBe(2);
    const receipt = await prisma.arhReservationCommand.findFirstOrThrow({ where: { reservationId: hold.reservationId } });
    expect(receipt).toMatchObject({ target: "HELD", revision: 4, routeBefore: hold.route, routeAfter: moved.route });
    await expect(createArhHold(a.token, a.input)).rejects.toMatchObject({ code: "reservation_state_conflict" });
    await expect(rebookArhHold(a.token, { ...input, revision: 5 })).rejects.toMatchObject({ code: "idempotency_conflict" });
    await expect(prisma.appointment.update({ where: { id: before[0].appointmentId }, data: { workplaceId: a.first.id } })).rejects.toThrow();
    await expect(createAppointment(a.companyId, {
      workplaceId: a.first.id, date: tomorrow, start: "09:15", end: "09:30", contactName: "Local client",
    })).resolves.toBeTruthy();
    await expect(createAppointment(a.companyId, {
      workplaceId: a.second.id, date: tomorrow, start: "09:15", end: "09:30", contactName: "Local client",
    })).rejects.toThrow();
    const confirmed = await confirmArhHold(a.token, { ...transition(a, hold.reservationId), revision: 5 });
    expect(confirmed).toEqual({ ...moved, revision: 5, state: "CONFIRMED" });
    await expect(rebookArhHold(a.token, input)).rejects.toMatchObject({ code: "reservation_state_conflict" });
  });

  it("leaves all original appointments and revision intact when the last proposed slot conflicts", async () => {
    const a = await fixture(1);
    const hold = await createArhHold(a.token, a.input);
    const input = rebooking(a, hold.reservationId);
    await prisma.workplaceCapability.create({ data: { companyId: a.companyId, workplaceId: a.second.id, workGroupId: a.one.id } });
    const obstacle = await prisma.appointment.create({ data: {
      companyId: a.companyId, workplaceId: a.second.id, startAt: new Date(at("10:30")), endAt: new Date(at("11:00")),
    } });
    await expect(rebookArhHold(a.token, input)).rejects.toMatchObject({ code: "slot_conflict", operationId: "line-2" });
    expect(await createArhHold(a.token, a.input)).toEqual(hold);
    expect(await prisma.arhReservationCommand.count()).toBe(0);
    expect(await prisma.appointment.count()).toBe(3);
    await expect(createAppointment(a.companyId, {
      workplaceId: a.first.id, date: tomorrow, start: "09:15", end: "09:30", contactName: "Local client",
    })).rejects.toThrow();
    await prisma.appointment.delete({ where: { id: obstacle.id } });
    await expect(rebookArhHold(a.token, input)).resolves.toMatchObject({ state: "HELD", route: input.route, revision: 4 });
  });

  it("rejects foreign tenants, stale revision, changed identities or durations, unchanged route and missing capability", async () => {
    const a = await fixture(1), b = await fixture(2);
    const hold = await createArhHold(a.token, a.input);
    const input = rebooking(a, hold.reservationId);
    await expect(rebookArhHold(b.token, input)).rejects.toMatchObject({ code: "unauthorized" });
    await expect(rebookArhHold(b.token, { ...input, availability: { ...input.availability, connectionId: b.connectionId } }))
      .rejects.toMatchObject({ code: "reservation_not_found" });
    await expect(rebookArhHold(a.token, { ...input, revision: 3 })).rejects.toMatchObject({ code: "stale_revision" });
    await expect(rebookArhHold(a.token, { ...input, commandId: a.input.commandId })).rejects.toMatchObject({ code: "idempotency_conflict" });
    let changed = structuredClone(input);
    changed.availability.operations[0].workTypeId = "9999";
    await expect(rebookArhHold(a.token, changed)).rejects.toMatchObject({ code: "operation_set_changed" });
    changed = structuredClone(input);
    changed.availability.operations[0].durationMinutes = 30;
    await expect(rebookArhHold(a.token, changed)).rejects.toMatchObject({ code: "operation_set_changed" });
    await expect(rebookArhHold(a.token, { ...input, route: a.input.route })).rejects.toMatchObject({ code: "route_unchanged" });
    await expect(rebookArhHold(a.token, input)).rejects.toMatchObject({ code: "no_capable_post", operationId: "line-1" });
    expect(await createArhHold(a.token, a.input)).toEqual(hold);
    expect(await prisma.arhReservationCommand.count()).toBe(0);
    const released = await releaseArhHold(a.token, transition(a, hold.reservationId));
    expect(released.state).toBe("RELEASED");
    await expect(rebookArhHold(a.token, { ...input, revision: 5 })).rejects.toMatchObject({ code: "reservation_state_conflict" });
  });

  it("serializes relocation vs confirmation; later revisions can relocate again without rewriting history", async () => {
    const a = await fixture(1);
    const hold = await createArhHold(a.token, a.input);
    const input = rebooking(a, hold.reservationId);
    await prisma.workplaceCapability.create({ data: { companyId: a.companyId, workplaceId: a.second.id, workGroupId: a.one.id } });
    const results = await Promise.allSettled([
      rebookArhHold(a.token, input),
      confirmArhHold(a.token, transition(a, hold.reservationId)),
    ]);
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter(result => result.status === "rejected")[0]).toMatchObject({ reason: { code: "stale_revision" } });
    expect(await prisma.arhReservationCommand.count()).toBe(1);

    const b = await fixture(2);
    const other = await createArhHold(b.token, b.input);
    const first = rebooking(b, other.reservationId);
    await prisma.workplaceCapability.create({ data: { companyId: b.companyId, workplaceId: b.second.id, workGroupId: b.one.id } });
    const replay = await Promise.all([rebookArhHold(b.token, first), rebookArhHold(b.token, first)]);
    expect(replay[0]).toEqual(replay[1]);
    // Keep the new first slot, move only the second.
    const second = structuredClone(first);
    second.commandId = randomUUID();
    second.revision = 5;
    second.route.segments[1].start = at("10:15");
    second.route.segments[1].end = at("11:00");
    second.route.end = at("11:00");
    await expect(rebookArhHold(b.token, second)).resolves.toMatchObject({ revision: 5, route: second.route });
    const journal = await prisma.arhReservationCommand.findMany({ where: { reservationId: other.reservationId }, orderBy: { revision: "asc" } });
    expect(journal.map(command => ({ routeBefore: command.routeBefore, routeAfter: command.routeAfter }))).toEqual([
      { routeBefore: other.route, routeAfter: first.route },
      { routeBefore: first.route, routeAfter: second.route },
    ]);
    await expect(rebookArhHold(b.token, first)).rejects.toMatchObject({ code: "reservation_state_conflict" });
  });

  it("fails closed for historical holds without operation identity snapshots but permits release", async () => {
    const a = await fixture(1);
    const hold = await createArhHold(a.token, a.input);
    await prisma.$executeRaw`UPDATE "ArhReservation" SET "operationsSnapshot" = NULL WHERE id = ${hold.reservationId}`;
    const input = rebooking(a, hold.reservationId);
    await expect(rebookArhHold(a.token, input)).rejects.toMatchObject({ code: "operation_snapshot_unavailable" });
    await expect(releaseArhHold(a.token, transition(a, hold.reservationId))).resolves.toMatchObject({ state: "RELEASED" });
  });
});

it("keeps a seven-day ARH operation on one post across nights and confirms the same booking", async () => {
  const a = await fixture(1);
  await prisma.company.update({ where: { id: a.companyId }, data: { dayStart: 600, dayEnd: 1200 } });
  const date = (i: number, hour: number) => new Date(Date.parse(at("00:00")) + i * 86_400_000 + hour * 3_600_000).toISOString();
  const workIntervals = Array.from({ length: 7 }, (_, i) => ({ start: date(i, 10), end: date(i, 20) }));
  const start = workIntervals[0].start, end = workIntervals[6].end;
  const input = {
    ...a.input,
    availability: { ...a.input.availability, from: start, to: end,
      operations: [{ ...a.input.availability.operations[0], durationMinutes: 4200 }] },
    route: { start, end, segments: [{ ...a.input.route.segments[0], start, end,
      durationMinutes: 4200, reservedMinutes: 4200, workIntervals }] },
  };
  const altered = structuredClone(input);
  altered.route.segments[0].workIntervals[1].start = date(1, 11);
  await expect(createArhHold(a.token, altered)).rejects.toMatchObject({ code: "invalid_route" });
  const overlap = await prisma.appointment.create({ data: {
    companyId: a.companyId, workplaceId: a.first.id, startAt: new Date(date(2, 22)), endAt: new Date(date(2, 23)),
  } });
  await expect(createArhHold(a.token, input)).rejects.toMatchObject({ code: "slot_conflict" });
  await prisma.appointment.delete({ where: { id: overlap.id } });
  const hold = await createArhHold(a.token, input);
  expect(hold.route).toEqual(input.route);
  const rows = await prisma.appointment.findMany({ where: { companyId: a.companyId } });
  expect(rows).toHaveLength(1);
  expect(rows[0].startAt.toISOString()).toBe(start);
  expect(rows[0].endAt.toISOString()).toBe(end);
  const confirmed = await confirmArhHold(a.token, { requestId: input.requestId, reservationId: hold.reservationId,
    connectionId: a.connectionId, commandId: randomUUID(), revision: 4 });
  expect(confirmed.state).toBe("CONFIRMED");
  expect(confirmed.route).toEqual(input.route);
});

describe("ARH production lifecycle", () => {
  it("posts once on issue, with mechanic time and only STO stock movements", async () => {
    vi.stubEnv("STO_ARH_PRODUCTION_WRITES","1");
    try {
      const a = await fixture(1);
      const ids = [randomUUID(),randomUUID()];
      a.input.availability.operations.forEach((op,i) => { op.operationId = ids[i]; op.dependsOn = i ? [ids[0]] : []; });
      a.input.route.segments.forEach((segment,i) => { segment.operationId = ids[i]; });
      const works = ids.map(operationId => ({ operationId, name:"Работа", normHours:"0.5", quantity:"1" }));
      const details = { requestNumber:"ZR-TEST", amount:15000, vehicle:{id:randomUUID(), make:"Toyota",model:"Camry",vin:"TESTVIN",plate:"TEST",year:2020},works };
      const held = await createArhHold(a.token,{...a.input,details});
      const confirmed = await confirmArhHold(a.token,{...transition(a,held.reservationId),details});
      const reservationId = confirmed.reservationId;
      const manager = await prisma.employee.create({data:{companyId:a.companyId,kind:"MANAGER",name:"Manager"}});
      const executor = await prisma.employee.create({data:{companyId:a.companyId,kind:"EXECUTOR",name:"Executor"}});
      const product = await prisma.product.create({data:{companyId:a.companyId,name:"STO part",unit:"шт"}});
      const parts = [
        {lineId:randomUUID(),name:"STO part",article:"ART",brand:"",unit:"шт",quantity:"1",price:5000,amount:5000,fromManager:false},
        {lineId:randomUUID(),name:"UK part",article:"UK",brand:"",unit:"шт",quantity:"1",price:9000,amount:0,fromManager:true},
      ];
      const snapshot = { requestNumber:details.requestNumber, partsFromManager:true, amount:15000, acceptedAt:new Date().toISOString(), mileage:10000,
        works:works.map(w=>({...w,hourlyRate:10000,amount:5000})),parts };
      const command = (stage:number,revision:number) => ({connectionId:a.connectionId, requestId:a.input.requestId, commandId:randomUUID(), stage,revision,occurredAt:new Date().toISOString(),snapshot});
      const stage5 = command(5,5), stage6 = command(6,6), stage7 = command(7,7);
      await applyArhProduction(a.token,reservationId,stage5);
      await expect(checkArhProductionReadiness(a.token,reservationId,stage5)).rejects.toMatchObject({code:"manager_required"});
      const segment = await prisma.arhReservationSegment.findFirstOrThrow({where:{companyId:a.companyId,reservationId}});
      await saveArhProductionLocal(a.companyId,segment.appointmentId,5,0,{managerId:manager.id,works:[],parts:[]});
      await expect(checkArhProductionReadiness(a.token,reservationId,stage5)).rejects.toMatchObject({code:"mechanic_time_required"});
      await saveArhProductionLocal(a.companyId,segment.appointmentId,5,1,{managerId:manager.id,
        works:ids.map(operationId=>({operationId,executorId:executor.id,actualMinutes:30})),parts:[]});
      await expect(checkArhProductionReadiness(a.token,reservationId,stage5)).rejects.toMatchObject({code:"part_mapping_required"});
      await saveArhProductionLocal(a.companyId,segment.appointmentId,5,2,{managerId:manager.id,
        works:ids.map(operationId=>({operationId,executorId:executor.id,actualMinutes:30})),
        parts:[{lineId:parts[0].lineId,productId:product.id}]});
      await expect(checkArhProductionReadiness(a.token,reservationId,stage5)).rejects.toMatchObject({code:"insufficient_stock"});
      const { createReceipt, addReceiptLine, postReceipt } = await import("@/lib/services/stock");
      const received = await createReceipt(a.companyId, {});
      await addReceiptLine(a.companyId, received.id, { productId: product.id, qty: 1, cost: 3000 });
      await postReceipt(a.companyId, received.id);
      await expect(checkArhProductionReadiness(a.token,reservationId,stage5)).resolves.toMatchObject({ready:true,stage:5,revision:5});
      await expect(checkArhProductionReadiness(a.token,reservationId,{...stage5,snapshot:{...snapshot,mileage:1}})).rejects.toMatchObject({code:"production_snapshot_stale"});
      await applyArhProduction(a.token,reservationId,stage6);
      await expect(checkArhProductionReadiness(a.token,reservationId,stage6)).resolves.toMatchObject({ready:true,stage:6,revision:6});
      expect(await prisma.workOrder.count({where:{companyId:a.companyId}})).toBe(0);
      const rows = await listScheduleAppointments(a.companyId,new Date(at("09:00")),new Date(at("12:00")));
      expect(rows.every(row=>displayedAppointmentStage(row).label==="Готова к выдаче")).toBe(true);
      await saveArhProductionLocal(a.companyId,segment.appointmentId,6,3,{managerId:null,works:[],parts:[]});
      await expect(checkArhProductionReadiness(a.token,reservationId,stage6)).rejects.toMatchObject({code:"manager_required"});
      await expect(applyArhProduction(a.token,reservationId,stage7)).rejects.toMatchObject({code:"manager_required"});
      await saveArhProductionLocal(a.companyId,segment.appointmentId,6,4,{managerId:manager.id,
        works:ids.map(operationId=>({operationId,executorId:executor.id,actualMinutes:30})),
        parts:[{lineId:parts[0].lineId,productId:product.id}]});
      const receipt = await applyArhProduction(a.token,reservationId,stage7);
      expect(receipt).toMatchObject({stage:7,revision:7,orderId:expect.any(String)});
      expect(await applyArhProduction(a.token,reservationId,stage7)).toEqual(receipt);
      expect(await applyArhProduction(a.token,reservationId,stage6)).toMatchObject({stage:6});
      await expect(applyArhProduction(a.token,reservationId,{...stage7,snapshot:{...snapshot,mileage:1}})).rejects.toMatchObject({code:"idempotency_conflict"});
      await expect(applyArhProduction(a.token,reservationId,command(6,8))).rejects.toMatchObject({code:"invalid_transition"});
      const order = await prisma.workOrder.findFirstOrThrow({where:{companyId:a.companyId},include:{works:true,items:true}});
      expect(order).toMatchObject({stage:"CLOSED",status:"POSTED"});
      expect(order.works.map(w=>w.actualMinutes)).toEqual([30,30]);
      expect(order.items.find(p=>p.name==="UK part")).toMatchObject({productId:null,price:0});
      expect(await prisma.stockMove.count({where:{companyId:a.companyId,docId:order.id,kind:"ORDER"}})).toBe(1);
      expect(await prisma.workOrder.count({where:{companyId:a.companyId}})).toBe(1);
      await expect(unpostOrder(a.companyId,order.id)).rejects.toThrow("АвтоРемХаб");
      await expect(addPayment(a.companyId,order.id,{amount:100,method:"CASH"})).rejects.toThrow("ARH");
      expect(await prisma.payment.count({where:{orderId:order.id}})).toBe(0);
      const paidAt = "2026-12-01";
      const payment = {orderId:order.id, invoiceNumber:"SCH-TEST/1", amount:15000, paidAt};
      const stage10 = {...command(10,10),payment};
      await expect(applyArhProduction(a.token,reservationId,{...stage10,payment:{...payment,amount:14999}})).rejects.toMatchObject({code:"payment_amount_mismatch"});
      await expect(applyArhProduction(a.token,reservationId,{...stage10,payment:{...payment,orderId:"another-order"}})).rejects.toMatchObject({code:"payment_order_mismatch"});
      const payments = await Promise.all([applyArhProduction(a.token,reservationId,stage10),applyArhProduction(a.token,reservationId,stage10)]);
      expect(payments[0]).toMatchObject({stage:10,revision:10,orderId:order.id});
      expect(payments[1]).toEqual(payments[0]);
      await expect(applyArhProduction(a.token,reservationId,{...stage10,payment:{...payment,amount:16000}})).rejects.toMatchObject({code:"idempotency_conflict"});
      await expect(applyArhProduction(a.token,reservationId,{...command(10,11),payment})).rejects.toMatchObject({code:"invalid_transition"});
      const booked = await prisma.payment.findMany({where:{orderId:order.id}});
      expect(booked).toHaveLength(1);
      expect(booked[0]).toMatchObject({companyId:a.companyId,amount:15000,method:"BANK_TRANSFER",paidAt:new Date(paidAt+"T00:00:00.000Z")});
      expect((await getOrder(a.companyId,order.id)).totals).toMatchObject({total:15000,paid:15000,due:0});
      expect(await prisma.stockMove.count({where:{companyId:a.companyId,docId:order.id,kind:"ORDER"}})).toBe(1);
      expect(await prisma.workOrder.count({where:{companyId:a.companyId}})).toBe(1);
      expect((await listScheduleAppointments(a.companyId,new Date(at("09:00")),new Date(at("12:00")))).every(row=>row.stage==="DONE")).toBe(true);
      expect(await getArhReservation(a.token,{reservationId})).toMatchObject({state:"CONFIRMED"});
    } finally { vi.unstubAllEnvs(); }
  });
});

describe("revised preliminary estimate", () => {
  it("replaces a 2h hold with four 2h works on one free post, atomically", async () => {
    const a = await fixture(1);
    await prisma.company.update({ where: { id: a.companyId }, data: { dayStart: 600, dayEnd: 1200 } });
    await prisma.workplaceCapability.create({ data: { companyId: a.companyId, workplaceId: a.second.id, workGroupId: a.one.id } });
    const firstOperation = { ...a.input.availability.operations[0], durationMinutes: 120 };
    const initial = {
      ...a.input, availability: { ...a.input.availability, from: at("10:00"), to: at("20:00"), operations: [firstOperation] },
      route: { start: at("10:00"), end: at("12:00"), segments: [{
        operationId: firstOperation.operationId, workplaceId: a.first.id, start: at("10:00"), end: at("12:00"),
        durationMinutes: 120, reservedMinutes: 120,
      }] },
    };
    const hold = await createArhHold(a.token, initial);
    const old = await prisma.arhReservationSegment.findFirstOrThrow({ where: { reservationId: hold.reservationId } });
    const obstacle = await prisma.appointment.create({ data: {
      companyId: a.companyId, workplaceId: a.first.id, startAt: new Date(at("15:00")), endAt: new Date(at("19:00")),
    } });
    const operations = Array.from({ length: 4 }, (_, i) => ({
      ...firstOperation, operationId: "line-" + (i + 1), dependsOn: i ? ["line-" + i] : [],
    }));
    const availability = { ...initial.availability, operations, replacePlan: true as const };
    const context = (await authenticateArhToken(a.token))!;
    const preview = await getArhAvailability(context, a.token, {
      ...availability, replacement: { requestId: hold.requestId, reservationId: hold.reservationId, revision: hold.revision },
    });
    const route = preview.routes[0];
    expect(route).toMatchObject({ start: at("10:00"), end: at("18:00") });
    expect(route.segments.map(s => s.workplaceId)).toEqual(Array(4).fill(a.second.id));
    const input = { ...initial, reservationId: hold.reservationId, revision: 4, commandId: randomUUID(), availability, route };
    const conflict = await prisma.appointment.create({ data: {
      companyId: a.companyId, workplaceId: a.second.id, startAt: new Date(at("17:00")), endAt: new Date(at("18:00")),
    } });
    await expect(rebookArhHold(a.token, input)).rejects.toMatchObject({ code: "slot_conflict" });
    expect(await getArhReservation(a.token, { reservationId: hold.reservationId })).toEqual(hold);
    expect(await prisma.appointment.findUnique({ where: { id: old.appointmentId } })).not.toBeNull();
    await prisma.appointment.delete({ where: { id: conflict.id } });
    const moved = await rebookArhHold(a.token, input);
    expect(moved).toEqual({ ...hold, revision: 4, route });
    expect(await rebookArhHold(a.token, input)).toEqual(moved);
    expect(await prisma.appointment.findUnique({ where: { id: old.appointmentId } })).toBeNull();
    expect(await prisma.appointment.findUnique({ where: { id: obstacle.id } })).not.toBeNull();
    expect(await prisma.arhReservationSegment.count({ where: { reservationId: hold.reservationId } })).toBe(4);
    await expect(createAppointment(a.companyId, {
      workplaceId: a.first.id, date: tomorrow, start: "10:00", end: "12:00", contactName: "Local client",
    })).resolves.toBeTruthy();
    // Remove three work lines rather than editing their normative hours.
    // The replacement must release the surplus interval, not merely shorten its label.
    const shortenedAvailability = { ...availability, operations: [operations[0]] };
    const shorter = await getArhAvailability(context, a.token, {
      ...shortenedAvailability, replacement: { requestId: hold.requestId, reservationId: hold.reservationId, revision: 4 },
    });
    const shortRoute = shorter.routes[0];
    expect(shortRoute).toMatchObject({ start: at("10:00"), end: at("12:00") });
    expect(shortRoute.segments).toHaveLength(1);
    const previousAppointments = await prisma.arhReservationSegment.findMany({
      where: { reservationId: hold.reservationId }, select: { appointmentId: true },
    });
    const shrunk = await rebookArhHold(a.token, {
      ...input, revision: 5, commandId: randomUUID(), availability: shortenedAvailability, route: shortRoute,
    });
    expect(shrunk).toEqual({ ...moved, revision: 5, route: shortRoute });
    expect(await prisma.appointment.count({ where: { id: { in: previousAppointments.map(row => row.appointmentId) } } })).toBe(0);
    expect(await prisma.arhReservationSegment.count({ where: { reservationId: hold.reservationId } })).toBe(1);
    await expect(createAppointment(a.companyId, {
      workplaceId: a.second.id, date: tomorrow, start: "12:00", end: "18:00", contactName: "Local client",
    })).resolves.toBeTruthy();
    await expect(confirmArhHold(a.token, { ...transition(a, hold.reservationId), revision: 6 }))
      .resolves.toEqual({ ...shrunk, revision: 6, state: "CONFIRMED" });
  });
});

