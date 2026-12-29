import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/db";
import { prepareWorkshopReset, previewWorkshopReset, resetSpecs, resetWorkshopData } from "@/lib/services/workshop-reset";
import { encrypt } from "@/lib/crypto";

beforeEach(() => { vi.stubEnv("STO_DEVELOPER_FULL_RESET", "1"); });
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("полная очистка СТО", () => {
  it("каждая модель явно удаляется или сохраняется по назначению", () => {
    const removed = resetSpecs("company", randomUUID()).map(spec => spec.model);
    const retained = ["holding", "company", "user", "membership", "companyRole", "session",
      "arhPairingCancellation", "offlineDetachReceipt", "offlineRetiredKey"];
    const all = Prisma.dmmf.datamodel.models.map(({ name }) => name[0].toLowerCase() + name.slice(1));
    expect([...removed, ...retained].sort()).toEqual(all.sort());
  });

  it("удаляет документы, интеграции и справочники, сохраняя аккаунты и другую СТО", async () => {
    const { id: companyId } = await prisma.company.create({ data: { name: "Альфа", hourPrice: 500 } });
    const other = await prisma.company.create({ data: { name: "Бета" } });
    const user = await prisma.user.create({ data: { name: "Owner", email: "owner@example.test", passwordHash: "hash" } });
    const role = await prisma.companyRole.create({ data: { companyId, name: "Custom" } });
    const membership = await prisma.membership.create({ data: { companyId, userId: user.id, role: "OWNER", customRoleId: role.id } });
    await prisma.employee.create({ data: { companyId, userId: user.id, name: "Owner" } });
    const client = await prisma.client.create({ data: { companyId, name: "Клиент" } });
    const otherClient = await prisma.client.create({ data: { companyId: other.id, name: "Другой клиент" } });
    const vehicle = await prisma.vehicle.create({ data: { companyId, clientId: client.id, make: "Toyota", model: "Camry" } });
    const order = await prisma.workOrder.create({ data: { companyId, clientId: client.id, vehicleId: vehicle.id, number: 1 } });
    const workplace = await prisma.workplace.create({ data: { companyId, name: "Пост" } });
    const appointment = await prisma.appointment.create({ data: {
      companyId, workplaceId: workplace.id, clientId: client.id, orderId: order.id,
      startAt: new Date("2026-12-29T10:00:00Z"), endAt: new Date("2026-12-29T11:00:00Z"),
    } });
    const connectionId = randomUUID();
    await prisma.arhConnection.create({ data: { companyId, connectionId, remoteOrganizationId: "7",
      incomingTokenHash: "a".repeat(64), outgoingToken: "encrypted", revokedAt: new Date() } });
    await prisma.arhRevocationOutbox.create({ data: { connectionId, deliveredAt: new Date() } });
    const reservation = await prisma.arhReservation.create({ data: {
      companyId, connectionId, requestId: randomUUID(), commandId: randomUUID(),
      requestRevision: 1, payloadHash: "b".repeat(64), state: "CONFIRMED", routeSnapshot: {},
    } });
    await prisma.arhReservationSegment.create({ data: { companyId, reservationId: reservation.id,
      operationId: "op", ordinal: 1, appointmentId: appointment.id } });
    await prisma.arhProduction.create({ data: { companyId, reservationId: reservation.id, orderId: order.id,
      stage: 7, revision: 1, snapshot: {}, localData: {} } });
    const device = await prisma.equipmentDevice.create({ data: { companyId, name: "Стенд" } });
    const equipmentOrder = await prisma.equipmentOrder.create({ data: { companyId, workOrderId: order.id, deviceId: device.id, payload: {} } });
    const result = await prisma.equipmentResult.create({ data: { equipmentOrderId: equipmentOrder.id, pdf: Buffer.from("pdf"), sha256: "c".repeat(64) } });
    await prisma.vehicleDocument.create({ data: { companyId, vehicleId: vehicle.id, workOrderId: order.id,
      equipmentResultId: result.id, source: "TECHNOVECTOR", pdf: Buffer.from("pdf"), sha256: "c".repeat(64) } });
    await prisma.diagnosticInbox.create({ data: { companyId, source: "LAUNCH", pdf: Buffer.from("pdf"), sha256: "d".repeat(64) } });
    await prisma.counter.create({ data: { companyId, key: "workOrder", value: 42 } });
    await prisma.trashItem.create({ data: { companyId, kind: "ORDER", docId: order.id, title: "Тест", data: {} } });

    const plan = await previewWorkshopReset(companyId);
    expect(plan.blockers).toEqual([]);
    expect(plan.total).toBeGreaterThan(15);
    expect(await resetWorkshopData(companyId, plan.digest)).toBe(plan.total);
    expect((await previewWorkshopReset(companyId)).total).toBe(0);
    expect(await prisma.company.findUnique({ where: { id: companyId } })).toMatchObject({ name: "Альфа", hourPrice: 0, documentNumberWidth: 5 });
    expect(await prisma.user.findUnique({ where: { id: user.id } })).toEqual(user);
    expect(await prisma.membership.findUnique({ where: { id: membership.id } })).toEqual(membership);
    expect(await prisma.companyRole.findUnique({ where: { id: role.id } })).toEqual(role);
    expect(await prisma.client.findUnique({ where: { id: otherClient.id } })).toEqual(otherClient);
    expect(await prisma.arhPairingCancellation.findUnique({ where: { connectionId } })).toMatchObject({ remoteOrganizationId: "7" });
    expect(await prisma.arhRevocationOutbox.findUnique({ where: { connectionId } })).toBeNull();
  });

  it("защищает от очистки при активных интеграциях и изменении состава данных", async () => {
    const { id: companyId } = await prisma.company.create({ data: { name: "Альфа" } });
    const mailbox = await prisma.diagnosticMailbox.create({ data: {
      companyId, host: "imap.example.test", login: "test@example.test", encryptedPassword: "test", enabled: true,
    } });
    const plan = await previewWorkshopReset(companyId);
    expect(plan.blockers.join(" ")).toContain("почты");
    await expect(resetWorkshopData(companyId, plan.digest)).rejects.toThrow("почты");
    await prisma.diagnosticMailbox.update({ where: { id: mailbox.id }, data: { enabled: false } });
    const next = await previewWorkshopReset(companyId);
    await prisma.client.create({ data: { companyId, name: "Новый" } });
    await expect(resetWorkshopData(companyId, next.digest)).rejects.toThrow("Состав данных изменился");
    expect(await prisma.diagnosticMailbox.count({ where: { companyId } })).toBe(1);
    expect(await prisma.client.count({ where: { companyId } })).toBe(1);
  });
  it("одной командой отключает источники только выбранной СТО и ждёт подтверждения ARH", async () => {
    const { id: companyId } = await prisma.company.create({ data: { name: "Альфа" } });
    const other = await prisma.company.create({ data: { name: "Бета" } });
    const mailbox = await prisma.diagnosticMailbox.create({ data: {
      companyId, host: "imap.example.test", login: "one@example.test", encryptedPassword: "test", enabled: true,
    } });
    const otherMailbox = await prisma.diagnosticMailbox.create({ data: {
      companyId: other.id, host: "imap.example.test", login: "two@example.test", encryptedPassword: "test", enabled: true,
    } });
    const device = await prisma.equipmentDevice.create({ data: { companyId, name: "Стенд", enabled: true } });
    const supplier = await prisma.integration.create({ data: { companyId, provider: "ROSSKO", encryptedCredentials: "test", isActive: true } });
    const connectionId = randomUUID();
    await prisma.arhConnection.create({ data: { companyId, connectionId, remoteOrganizationId: "7",
      incomingTokenHash: "a".repeat(64), outgoingToken: encrypt("b".repeat(43)), active: true } });
    await prisma.arhPairingCode.create({ data: { companyId, codeHash: "c".repeat(64), expiresAt: new Date(Date.now() + 60_000) } });
    const client = await prisma.client.create({ data: { companyId, name: "Сохраняется до очистки" } });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({}, { status: 401 }))
      .mockResolvedValueOnce(Response.json({ connectionId, state: "revoked" }));
    vi.stubGlobal("fetch", fetchMock);

    const plan = await previewWorkshopReset(companyId);
    expect(plan.canPrepare).toBe(true);
    await prepareWorkshopReset(companyId, plan.digest);
    expect(await prisma.arhConnection.findUnique({ where: { connectionId } })).toMatchObject({ active: false });
    expect(await prisma.diagnosticMailbox.findUnique({ where: { id: mailbox.id } })).toMatchObject({ enabled: false });
    expect(await prisma.diagnosticMailbox.findUnique({ where: { id: otherMailbox.id } })).toMatchObject({ enabled: true });
    expect(await prisma.equipmentDevice.findUnique({ where: { id: device.id } })).toMatchObject({ enabled: false });
    expect(await prisma.integration.findUnique({ where: { id: supplier.id } })).toMatchObject({ isActive: false });
    expect(await prisma.client.findUnique({ where: { id: client.id } })).toEqual(client);
    expect(await prisma.arhPairingCode.count({ where: { companyId, consumedAt: null } })).toBe(0);
    const failed = await previewWorkshopReset(companyId);
    expect(failed.blockers.join(" ")).toContain("не подтвердил");
    await expect(resetWorkshopData(companyId, failed.digest)).rejects.toThrow("не подтвердил");
    await prepareWorkshopReset(companyId, failed.digest);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect((await previewWorkshopReset(companyId)).blockers).toEqual([]);
  });

  it("не разрешает отключение или очистку без явного флага окружения", async () => {
    const { id: companyId } = await prisma.company.create({ data: { name: "Альфа" } });
    const mailbox = await prisma.diagnosticMailbox.create({ data: {
      companyId, host: "imap.example.test", login: "one@example.test", encryptedPassword: "test", enabled: true,
    } });
    const plan = await previewWorkshopReset(companyId);
    vi.stubEnv("STO_DEVELOPER_FULL_RESET", "0");
    await expect(prepareWorkshopReset(companyId, plan.digest)).rejects.toThrow("STO_DEVELOPER_FULL_RESET");
    await expect(resetWorkshopData(companyId, plan.digest)).rejects.toThrow("STO_DEVELOPER_FULL_RESET");
    expect(await prisma.diagnosticMailbox.findUnique({ where: { id: mailbox.id } })).toMatchObject({ enabled: true });
  });
});
