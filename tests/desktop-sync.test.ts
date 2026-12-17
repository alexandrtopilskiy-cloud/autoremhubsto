import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { gzipSync } from "node:zlib";
import { expect, it, vi } from "vitest";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { POST } from "@/app/api/offline/workstation/sync/route";
import { createSession, resolveSession } from "@/lib/auth-core";
import { prisma } from "@/lib/db";
import { registerCompany } from "@/lib/services/accounts";
import { addVehicle, createClient } from "@/lib/services/clients";
import { syncSnapshotSchema } from "@/lib/services/desktop-merge";
import { hashSyncPayload, requestDesktopSync, syncMessage } from "@/lib/services/desktop-sync";
import { createHolding } from "@/lib/services/holding";
import { checkUpgrade, pollDesktop } from "@/lib/services/local-desktop-sync";
import { desktopFormat, issueReplicaCode, readReplica, replicaDigest, requestDesktopReplica, requestReplica } from "@/lib/services/offline-replica";
import { issueWorkstationCode, pairWorkstation, requestDesktopShutdown, setOfflineMaster } from "@/lib/services/offline-reserve";
import { emergencyResetOfflineReserve, getPlatformOfflineReset } from "@/lib/services/platform-offline-reset";
import { hasOnlineConflict, masterReview, submitReview } from "@/lib/services/sync-review";
import { createReceipt } from "@/lib/services/stock";
import { createOrder } from "@/lib/services/orders";

async function fixture(name: string) {
  const { company, user } = await registerCompany({
    companyName: name, name, email: `${name}@example.test`, password: "password123",
  });
  const member = await prisma.membership.findUniqueOrThrow({
    where: { userId_companyId: { userId: user.id, companyId: company.id } },
  });
  const client = await createClient(company.id, { name: "Клиент" });
  const order = await createOrder(company.id, { clientId: client.id, reason: "Исходная причина" });
  return { company, user, member, client, order };
}

async function activate(f: Awaited<ReturnType<typeof fixture>>) {
  const companyId = f.company.id;
  await setOfflineMaster(companyId, f.user.id, f.member.id);
  const { code } = await issueWorkstationCode(companyId, f.user.id);
  const key = generateKeyPairSync("ed25519");
  const publicKey = key.publicKey.export({ format: "der", type: "spki" }).toString("base64url");
  const signature = (body: string) => sign(null, Buffer.from(body), key.privateKey).toString("base64url");
  expect(await pairWorkstation({ code, name: "PC", publicKey, signature: signature(`autoremhubsto/workstation-pair/v1\n${code}\nPC`) })).toBe(true);
  const deviceId = randomUUID();
  const call = (operation: object, device = deviceId) => {
    const input = { at: Date.now(), deviceId: device, companyId, payload: JSON.stringify(operation) };
    return requestDesktopSync({ ...input, publicKey, signature: signature(syncMessage(input)) });
  };
  const transport = (operation: object, substitute?: string) => {
    const payload = JSON.stringify(operation);
    const at = Date.now();
    const input = { companyId, deviceId, at, payload };
    const body = new Uint8Array(gzipSync(substitute ?? payload));
    return POST(new Request("http://localhost/api/offline/workstation/sync", {
      method: "POST", body,
      headers: {
        "content-encoding": "gzip", "content-length": String(body.length),
        "x-sto-company": companyId, "x-sto-device": deviceId, "x-sto-at": String(at),
        "x-sto-key": publicKey, "x-sto-proof": signature(syncMessage(input)),
        "x-sto-payload-hash": hashSyncPayload(payload),
      },
    }));
  };
  const read = () => prisma.$transaction(tx => readReplica(tx, companyId));
  const baseline = await read();
  const enrolled = await call({ kind: "pulse", digest: baseline.digest, initialized: true });
  if (enrolled.status !== 200 || !("proof" in enrolled.body)) throw new Error("Checkpoint missing");
  const { proof } = enrolled.body;
  const expire = () => prisma.offlineDesktopSync.update({ where: { companyId }, data: { leaseUntil: new Date(0) } });
  return { call, transport, read, baseline, proof, expire, companyId, publicKey, signature, deviceId };
}

it("закрывает запись по СТО, применяет данные и открывает доступ только после подтверждения второй базы", async () => {
  const a = await fixture("alpha"), b = await fixture("beta");
  const removed = await createOrder(a.company.id, { clientId: a.client.id });
  const alignmentWork = await prisma.work.create({ data: { companyId: a.company.id, name: "Alignment test" } });
  const sync = await activate(a);
  await prisma.company.update({ where: { id: a.company.id }, data: { alignmentReminderWorkId: alignmentWork.id } });
  const wire = await sync.transport({ kind: "probe" });
  expect(wire.status).toBe(200);
  expect(await wire.json()).toEqual({ mode: "online" });
  expect((await sync.transport({ kind: "probe" }, '{"kind":"finish"}')).status).toBe(400);
  const { token } = await createSession(a.user.id, a.company.id);
  const cloudBeforeOutage = await prisma.client.update({ where: { id: a.client.id }, data: { name: "Обновлено онлайн" } });
  await sync.expire();
  expect((await resolveSession(token))?.perms.sections.orders).toBe("VIEW");
  await expect(prisma.workOrder.update({ where: { id: a.order.id }, data: { reason: "Запрещено" } })).rejects.toThrow("STO_OFFLINE_READ_ONLY");
  await expect(createOrder(a.company.id, { clientId: a.client.id })).rejects.toThrow("STO_OFFLINE_READ_ONLY");
  await expect(prisma.workOrder.delete({ where: { id: a.order.id } })).rejects.toThrow("STO_OFFLINE_READ_ONLY");
  await expect(prisma.workOrder.update({ where: { id: b.order.id }, data: { reason: "Другая СТО" } })).resolves.toBeDefined();
  expect(await sync.call({ kind: "probe" }, randomUUID())).toEqual({ status: 403 });
  expect(await sync.call({ kind: "pulse", digest: sync.baseline.digest, initialized: true })).toEqual({ status: 200, body: { mode: "blocked" } });
  const local = structuredClone(sync.baseline);
  const companyTable = local.tables.find(table => table.table === "Company")!;
  expect(JSON.parse(companyTable.rows[0])).not.toHaveProperty("alignmentReminderWorkId");
  companyTable.rows[0] = companyTable.rows[0].replace('"name": "alpha"', '"name": "alpha local"');
  expect(JSON.parse(companyTable.rows[0]).name).toBe("alpha local");
  // Preserve the exact PostgreSQL JSON text for all fields other than the one edited.
  const workOrders = local.tables.find(table => table.table === "WorkOrder")!;
  const original = workOrders.rows.find(row => row.includes(a.order.id))!;
  const createdId = "zz-desktop-order";
  workOrders.rows = workOrders.rows.filter(row => !row.includes(removed.id))
    .map(row => row.replace("Исходная причина", "Локальная причина"));
  workOrders.rows.push(original.replace(a.order.id, createdId)
    .replace('"number": 1', '"number": 3').replace("Исходная причина", "Новый офлайн-наряд"));
  const counters = local.tables.find(table => table.table === "Counter")!;
  counters.rows = counters.rows.map(row => row.includes('"workOrder"') ? row.replace('"value": 2', '"value": 3') : row);
  local.digest = replicaDigest(a.company.id, local.tables);
  const id = randomUUID();
  const send = { kind: "sync", id, baseline: sync.baseline, local, proof: sync.proof };
  const reply = await sync.call(send);
  if (reply.status !== 200 || !("snapshot" in reply.body) || !reply.body.snapshot) throw new Error("Upload missing");
  const saved = await prisma.workOrder.findUniqueOrThrow({ where: { id: a.order.id } });
  expect(saved.reason).toBe("Локальная причина");
  expect(await prisma.company.findUniqueOrThrow({ where: { id: a.company.id } })).toMatchObject({
    name: "alpha local", alignmentReminderWorkId: alignmentWork.id,
  });
  expect(await prisma.workOrder.findUnique({ where: { id: removed.id } })).toBeNull();
  expect(await prisma.workOrder.findUnique({ where: { id: createdId } }))
    .toMatchObject({ companyId: a.company.id, reason: "Новый офлайн-наряд", number: 3 });
  expect(await prisma.client.findUnique({ where: { id: a.client.id } })).toEqual(cloudBeforeOutage);
  expect((await resolveSession(token))?.cloudReadOnly).toBe(true);
  expect(await sync.call(send)).toEqual(reply);
  expect(await sync.call({ kind: "finish", id, digest: local.digest })).toEqual({ status: 409 });
  const finish = { kind: "finish", id, digest: syncSnapshotSchema.parse(reply.body.snapshot).digest };
  expect(await sync.call(finish)).toEqual({ status: 200, body: { mode: "online" } });
  expect(await sync.call(finish)).toEqual({ status: 200, body: { mode: "online" } });
  expect((await resolveSession(token))?.perms.sections.orders).toBe("FULL");
  await expect(createOrder(a.company.id, { clientId: a.client.id })).resolves.toBeDefined();
});

it("сохраняет обе базы при конфликте одной строки и оставляет запись закрытой", async () => {
  const f = await fixture("conflict");
  const sync = await activate(f);
  await prisma.workOrder.update({ where: { id: f.order.id }, data: { reason: "Серверная причина" } });
  await sync.expire();
  const local = structuredClone(sync.baseline);
  const table = local.tables.find(x => x.table === "WorkOrder")!;
  table.rows[0] = table.rows[0].replace("Исходная причина", "Локальная причина");
  local.digest = replicaDigest(f.company.id, local.tables);
  const send = { kind: "sync", id: randomUUID(), baseline: sync.baseline, local, proof: sync.proof };
  expect(await sync.call(send)).toMatchObject({ status: 409, body: { error: expect.stringContaining("Конфликт синхронизации") } });
  const actor = { companyId: f.company.id, userId: f.user.id };
  const review = await masterReview(actor);
  expect(review?.issues).toMatchObject([{ cloud: expect.stringContaining("Серверная причина"), local: expect.stringContaining("Локальная причина") }]);
  expect((await prisma.workOrder.findUniqueOrThrow({ where: { id: f.order.id } })).reason).toBe("Серверная причина");
  await expect(prisma.workOrder.delete({ where: { id: f.order.id } })).rejects.toThrow("STO_OFFLINE_READ_ONLY");
  const decision = { revision: review!.revision, choices: ["local"] };
  await expect(submitReview({ ...actor, userId: "another" }, decision)).rejects.toThrow();
  await expect(submitReview(actor, { ...decision, revision: "x".repeat(64) })).rejects.toThrow();
  await submitReview(actor, decision);
  await expect(submitReview(actor, decision)).rejects.toThrow();
  const reply = await sync.call(send);
  expect(reply.status).toBe(200);
  expect((await prisma.workOrder.findUniqueOrThrow({ where: { id: f.order.id } })).reason).toBe("Локальная причина");
  expect(await sync.call({ kind: "finish", id: send.id, digest: local.digest })).toMatchObject({ status: 200 });
});

it("обновляет контрольную копию v1 и синхронизирует поля веб-кабинета и рекомендации v2", async () => {
  const a = await fixture("upgraded");
  const b = await fixture("unrelated");
  const companyId = a.company.id;
  await createHolding(companyId, a.user.id, { name: "Сеть", prefix: "AX" });
  await prisma.client.update({ where: { id: a.client.id }, data: { personFirstName: "Андрей" } });
  await prisma.workOrderItem.create({ data: {
    orderId: a.order.id, name: "Масло", price: 12345, qty: 2, note: "Клиент", unit: "л",
  } });
  await prisma.workOrderWork.create({ data: {
    orderId: a.order.id, name: "Монтаж", price: 5000, normHours: 1.5, multiplicity: 3, unitNormHours: 0.5,
  } });
  for (const f of [a, b]) {
    const vehicle = await addVehicle(f.company.id, f.client.id, { make: "Kia", model: "Rio" });
    await prisma.recommendationDocument.create({ data: {
      companyId: f.company.id, vehicleId: vehicle.id,
      lines: { create: { name: f.company.name, kind: "WORK", qty: 1, position: 0 } },
    } });
  }
  const sync = await activate(a);
  expect(sync.baseline.tables.some(t => t.table === "RecommendationLine")).toBe(false);
  const pulse = await sync.call({ kind: "pulse", digest: sync.baseline.digest, initialized: true, format: desktopFormat });
  if (pulse.status !== 200 || !("proof" in pulse.body) || !("snapshot" in pulse.body) || !pulse.body.snapshot) throw new Error("Missing upgrade");
  expect(pulse.body).toMatchObject({ branchPrefix: "AX" });
  const baseline = syncSnapshotSchema.parse(pulse.body.snapshot);
  const local = structuredClone(baseline);
  const rows = (name: string) => local.tables.find(t => t.table === name)!.rows;
  expect(rows("RecommendationLine")).toHaveLength(1);
  expect(JSON.parse(rows("RecommendationLine")[0]).name).toBe("upgraded");
  expect(JSON.parse(rows("Client")[0]).personFirstName).toBe("Андрей");
  expect(JSON.parse(rows("WorkOrderWork")[0])).toMatchObject({ multiplicity: 3, unitNormHours: 0.5 });
  expect(JSON.parse(rows("WorkOrderItem")[0])).toMatchObject({ note: "Клиент", unit: "л" });
  expect(JSON.parse(rows("Company")[0])).not.toHaveProperty("holdingId");
  expect(JSON.parse(rows("User")[0])).not.toHaveProperty("passwordHash");
  checkUpgrade(local, baseline);
  rows("WorkOrderItem")[0] = rows("WorkOrderItem")[0].replace("Клиент", "Со склада");
  expect(() => checkUpgrade(local, baseline)).toThrow("несверенные данные");
  rows("RecommendationLine")[0] = rows("RecommendationLine")[0].replace("upgraded", "Фильтр");
  local.digest = replicaDigest(companyId, local.tables, desktopFormat);
  await sync.expire();
  const id = randomUUID();
  const send = { kind: "sync", id, local, proof: pulse.body.proof, baseline };
  expect((await sync.call({ ...send, baseline: sync.baseline })).status).toBe(400);
  const reply = await sync.call(send);
  expect(reply).toMatchObject({ status: 200, body: { digest: local.digest, branchPrefix: "AX" } });
  expect((await sync.call({ kind: "finish", id, digest: local.digest, format: desktopFormat })).status).toBe(200);
  expect(await prisma.workOrderItem.findFirst({ where: { orderId: a.order.id } })).toMatchObject({ note: "Со склада" });
  expect(await prisma.recommendationLine.findFirst({ where: { document: { companyId } } })).toMatchObject({ name: "Фильтр" });
});

it.each(["local", "cloud"] as const)("один номер у двух ЗН и приходов, исходный номер остаётся за %s", async keep => {
  const f = await fixture("parallel");
  const sync = await activate(f);
  const { companyId } = sync;
  const actor = { companyId, userId: f.user.id };
  const other = await fixture("outsider");
  const remote = await createOrder(companyId, { clientId: f.client.id, reason: "Сайт" });
  const receipt = await createReceipt(companyId, { comment: "Сайт" });
  const local = await sync.read();
  const remap = (table: string, from: string, to: string) => {
    const data = local.tables.find(t => t.table === table)!;
    data.rows = data.rows.map(row => row.replace(from, to).replace("Сайт", "Автономно"));
  };
  remap("WorkOrder", remote.id, "zz-local-order");
  remap("Receipt", receipt.id, "zz-local-receipt");
  local.digest = replicaDigest(companyId, local.tables);
  // A third order takes the next free number while the PC is unreachable.
  await createOrder(companyId, { clientId: f.client.id, reason: "Позже" });
  await sync.expire();
  const send = { kind: "sync", ordered: keep === "cloud", id: randomUUID(), baseline: sync.baseline, local, proof: sync.proof };
  expect(await hasOnlineConflict(companyId)).toBe(false);
  const conflict = await sync.transport(send);
  expect(conflict.status).toBe(409);
  expect(await conflict.json()).toMatchObject({ conflict: true, error: expect.stringContaining("требуется синхронизация баз данных под Мастер-аккаунтом") });
  expect(await hasOnlineConflict(companyId)).toBe(true);
  expect(await hasOnlineConflict(other.company.id)).toBe(false);
  const first = (await masterReview(actor))!;
  await prisma.offlineDesktopSync.update({ where: { companyId }, data: { checkpoint: { review: { ...first, onlineUntil: 0 } } } });
  expect(await hasOnlineConflict(companyId)).toBe(false);
  expect((await sync.transport(send)).status).toBe(409);
  expect(await hasOnlineConflict(companyId)).toBe(true);
  expect((await masterReview(actor))?.revision).toBe(first.revision);
  expect(await masterReview({ companyId, userId: other.user.id })).toBeNull();
  const review = (await masterReview(actor))!;
  expect(review.issues).toMatchObject([
    { title: "Заказ-наряд ЗН-2", next: "Заказ-наряд ЗН-4", localOnly: keep === "local" },
    { title: "Приход ПН-1", next: "Приход ПН-2" },
  ]);
  expect(await prisma.workOrder.count({ where: { companyId } })).toBe(3);
  const selection = { revision: review.revision, choices: [keep, keep] };
  await expect(submitReview(actor, { ...selection, choices: [keep] })).rejects.toThrow();
  if (keep === "local") await expect(submitReview(actor, { ...selection, choices: ["cloud", "cloud"] })).rejects.toThrow();
  await submitReview(actor, selection);
  await expect(createOrder(companyId, { clientId: f.client.id })).rejects.toThrow("STO_OFFLINE_READ_ONLY");
  const result = await sync.call(send);
  if (result.status !== 200 || !("digest" in result.body)) throw new Error("Missing sync result");
  expect(await sync.call(send)).toEqual(result);
  expect(await masterReview(actor)).toBeNull();
  expect(await hasOnlineConflict(companyId)).toBe(false);
  expect(await prisma.workOrder.findUnique({ where: { id: remote.id } })).toMatchObject({ number: keep === "cloud" ? 2 : 4, reason: "Сайт" });
  expect(await prisma.workOrder.findUnique({ where: { id: "zz-local-order" } })).toMatchObject({ number: keep === "local" ? 2 : 4, reason: "Автономно" });
  expect(await prisma.receipt.count({ where: { companyId } })).toBe(2);
  await expect(createOrder(companyId, { clientId: f.client.id })).rejects.toThrow("STO_OFFLINE_READ_ONLY");
  expect(await sync.call({ kind: "finish", id: send.id, digest: result.body.digest })).toMatchObject({ status: 200 });
  expect((await createOrder(companyId, { clientId: f.client.id })).number).toBe(5);
  expect((await createReceipt(companyId, {})).number).toBe(3);
});

it("без диалога объединяет новые документы, присутствующие только на одной из сторон", async () => {
  const f = await fixture("union");
  const sync = await activate(f);
  const { companyId } = sync;
  const receipt = await createReceipt(companyId, { comment: "Только на ПК" });
  const local = await sync.read();
  await prisma.receipt.delete({ where: { id: receipt.id } });
  await prisma.counter.delete({ where: { companyId_key: { companyId, key: "receipt" } } });
  const order = await createOrder(companyId, { clientId: f.client.id, reason: "Только на сайте" });
  await sync.expire();
  const id = randomUUID();
  const result = await sync.call({ kind: "sync", id, baseline: sync.baseline, local, proof: sync.proof });
  if (result.status !== 200 || !("digest" in result.body) || !("snapshot" in result.body)) throw new Error("No merged snapshot");
  expect(result.body.snapshot).toEqual(await sync.read());
  expect(await prisma.workOrder.findUnique({ where: { id: order.id } })).toBeTruthy();
  expect(await prisma.receipt.findUnique({ where: { id: receipt.id } })).toBeTruthy();
  expect(await sync.call({ kind: "finish", id, digest: result.body.digest })).toMatchObject({ status: 200 });
});

it("переносит зависимые коды вместе с клиентом и не смешивает две карточки", async () => {
  const f = await fixture("parallel-clients");
  const sync = await activate(f);
  const { companyId } = sync;
  const remote = await createClient(companyId, { name: "Онлайн" }, { lastName: "Онлайн" });
  const vehicle = await addVehicle(companyId, remote.id, { make: "Kia", model: "Rio" });
  const local = await sync.read();
  for (const { table, rows } of local.tables) {
    if (!["Client", "ClientContact", "Vehicle"].includes(table)) continue;
    for (const [i, raw] of rows.entries()) {
      if (!raw.includes(remote.id)) continue;
      const id = JSON.parse(raw).id as string;
      rows[i] = raw.replaceAll(remote.id, "zz-client").replace(id, "zz-" + table).replace("Онлайн", "Локально");
    }
  }
  local.digest = replicaDigest(companyId, local.tables);
  await sync.expire();
  const id = randomUUID();
  const send = { kind: "sync", id, ordered: true, baseline: sync.baseline, local, proof: sync.proof };
  expect((await sync.call(send)).status).toBe(409);
  const actor = { companyId, userId: f.user.id };
  const review = (await masterReview(actor))!;
  expect(review.issues).toMatchObject([{ title: "Код клиента 000002", next: "Код 000003" }]);
  await submitReview(actor, { revision: review.revision, choices: ["cloud"] });
  const result = await sync.call(send);
  if (result.status !== 200 || !("digest" in result.body)) throw new Error("Missing sync result");
  const saved = await prisma.client.findUniqueOrThrow({ where: { id: "zz-client" }, include: { vehicles: true, contacts: true } });
  expect(saved.code).toBe("000003");
  expect(saved.vehicles[0].code).toBe("000003" + vehicle.code!.slice(6));
  expect(saved.contacts[0].code).toBe("00000301");
  expect(await sync.call({ kind: "finish", id, digest: result.body.digest })).toMatchObject({ status: 200 });
});

it("подтверждает отключение и не позволяет старому heartbeat восстановить аренду", async () => {
  const f = await fixture("shutdown-protocol");
  const sync = await activate(f);
  const { shutdownId } = await requestDesktopShutdown(sync.companyId, f.user.id, sync.deviceId);
  const ack = { kind: "shutdown-ack", shutdownId, format: sync.baseline.format, digest: sync.baseline.digest };
  expect(await sync.call({ ...ack, shutdownId: randomUUID() })).toMatchObject({ status: 409 });
  expect(await sync.call(ack)).toMatchObject({ status: 200, body: { mode: "disabled", shutdownId } });
  expect(await sync.call(ack)).toMatchObject({ status: 200, body: { mode: "disabled", shutdownId } });
  expect(await sync.call({ ...ack, shutdownId: randomUUID() })).toMatchObject({ status: 409 });
  expect(await requestDesktopShutdown(sync.companyId, f.user.id, sync.deviceId)).toEqual({ shutdownId });
  expect(await sync.call({ kind: "pulse", digest: sync.baseline.digest, initialized: true })).toMatchObject({ status: 200, body: { mode: "disabled", shutdownId } });
  expect(await prisma.offlineDesktopSync.findUniqueOrThrow({ where: { companyId: sync.companyId } })).toMatchObject({ leaseUntil: null, shutdownId });
  await expect(createOrder(sync.companyId, { clientId: f.client.id })).resolves.toBeDefined();
});

it("полная отвязка требует подтверждения отключения и допускает повтор подтверждения удаления", async () => {
  const f = await fixture("detach-protocol");
  const sync = await activate(f);
  const { shutdownId } = await requestDesktopShutdown(sync.companyId, f.user.id, sync.deviceId, true);
  const ready = { kind: "detach-ready", shutdownId };
  const finish = { kind: "detach-finish", shutdownId };
  expect(await sync.call(ready)).toMatchObject({ status: 409 });
  expect(await sync.call(finish)).toMatchObject({ status: 409 });
  expect(await sync.call({ kind: "shutdown-ack", shutdownId, format: sync.baseline.format, digest: sync.baseline.digest })).toMatchObject({ status: 200, body: { mode: "disabled" } });
  expect(await sync.call(ready)).toMatchObject({ status: 200, body: { mode: "detach-authorized", shutdownId } });
  expect(await sync.call(finish)).toMatchObject({ status: 200, body: { mode: "detached", shutdownId } });
  expect(await prisma.offlineWorkstation.findUnique({ where: { companyId: sync.companyId } })).toBeNull();
  expect(await prisma.offlineDesktopSync.findUnique({ where: { companyId: sync.companyId } })).toBeNull();
  expect((await sync.transport(finish)).status).toBe(200);
  expect((await sync.transport({ kind: "probe" })).status).toBe(403);
});

it("повторная привязка требует нового ключа и отзывает старый", async () => {
  const f = await fixture("reactivation");
  const sync = await activate(f);
  const { shutdownId } = await requestDesktopShutdown(sync.companyId, f.user.id, sync.deviceId);
  await expect(issueWorkstationCode(sync.companyId, f.user.id)).rejects.toThrow();
  expect(await sync.call({ kind: "shutdown-ack", shutdownId, format: sync.baseline.format, digest: sync.baseline.digest })).toMatchObject({ status: 200, body: { mode: "disabled" } });
  const { code } = await issueWorkstationCode(sync.companyId, f.user.id);
  const message = `autoremhubsto/workstation-pair/v1\n${code}\nPC`;
  expect(await pairWorkstation({ code, name: "PC", publicKey: sync.publicKey, signature: sync.signature(message) })).toBe(false);
  const fresh = generateKeyPairSync("ed25519");
  const publicKey = fresh.publicKey.export({ format: "der", type: "spki" }).toString("base64url");
  expect(await pairWorkstation({ code, name: "PC", publicKey, signature: sign(null, Buffer.from(message), fresh.privateKey).toString("base64url") })).toBe(true);
  expect(await sync.call({ kind: "probe" })).toMatchObject({ status: 403 });
  const status = { kind: "reactivate-status", shutdownId };
  const ready = { kind: "reactivate-ready", shutdownId };
  expect(await sync.transport(status)).toMatchObject({ status: 200 });
  expect(await sync.call(status)).toMatchObject({ status: 200, body: { mode: "disabled", shutdownId } });
  expect(await sync.call(ready)).toMatchObject({ status: 200, body: { mode: "reactivation-authorized", shutdownId } });
  expect((await sync.transport(ready)).status).toBe(200);
  expect((await sync.transport({ ...ready, shutdownId: randomUUID() })).status).toBe(403);
  expect(await sync.call(ready, randomUUID())).toMatchObject({ status: 403 });
  expect(await sync.call({ kind: "detach-finish", shutdownId })).toMatchObject({ status: 403 });
  expect(await prisma.offlineWorkstation.findUnique({ where: { companyId: sync.companyId } })).toMatchObject({ publicKey });
  expect(await prisma.offlineDesktopSync.findUnique({ where: { companyId: sync.companyId } })).toBeNull();
});

it("запрос полной отвязки исключает выдачу нового кода до завершения удаления", async () => {
  const f = await fixture("detach-replacement");
  const sync = await activate(f);
  const { shutdownId } = await requestDesktopShutdown(sync.companyId, f.user.id, sync.deviceId, true);
  expect(await sync.call({ kind: "shutdown-ack", shutdownId, format: sync.baseline.format, digest: sync.baseline.digest })).toMatchObject({ status: 200, body: { mode: "disabled" } });
  await expect(issueWorkstationCode(sync.companyId, f.user.id)).rejects.toThrow();
  expect(await sync.call({ kind: "reactivate-ready", shutdownId })).toMatchObject({ status: 409 });
  expect(await sync.call({ kind: "reactivate-status", shutdownId })).toMatchObject({ status: 200, body: { mode: "disabled", detachRequested: true } });
  expect(await sync.call({ kind: "detach-ready", shutdownId })).toMatchObject({ status: 200, body: { mode: "detach-authorized" } });
});

it("повторная настройка атомарно отзывает ключ только после подтверждения отключения", async () => {
  const f = await fixture("reactivation-ready");
  const sync = await activate(f);
  const { shutdownId } = await requestDesktopShutdown(sync.companyId, f.user.id, sync.deviceId);
  const status = { kind: "reactivate-status", shutdownId };
  const ready = { kind: "reactivate-ready", shutdownId };
  expect(await sync.call(status)).toMatchObject({ status: 200, body: { mode: "shutdown-pending", shutdownId } });
  expect(await sync.call(ready)).toMatchObject({ status: 409 });
  expect(await sync.call({ kind: "shutdown-ack", shutdownId, format: sync.baseline.format, digest: sync.baseline.digest })).toMatchObject({ status: 200, body: { mode: "disabled" } });
  expect(await sync.call({ ...ready, shutdownId: randomUUID() })).toMatchObject({ status: 409 });
  expect(await sync.call(ready)).toMatchObject({ status: 200, body: { mode: "reactivation-authorized", shutdownId } });
  expect(await sync.call(ready)).toMatchObject({ status: 200, body: { mode: "reactivation-authorized", shutdownId } });
  expect(await prisma.offlineDesktopSync.findUnique({ where: { companyId: sync.companyId } })).toBeNull();
  expect(await prisma.offlineWorkstation.findUnique({ where: { companyId: sync.companyId } })).toBeNull();
  await expect(requestDesktopShutdown(sync.companyId, f.user.id, sync.deviceId, true)).rejects.toThrow();
  const { code } = await issueWorkstationCode(sync.companyId, f.user.id);
  expect(await pairWorkstation({ code, name: "PC", publicKey: sync.publicKey, signature: sync.signature(`autoremhubsto/workstation-pair/v1\n${code}\nPC`) })).toBe(false);
  expect(await sync.call(ready)).toMatchObject({ status: 200, body: { mode: "reactivation-authorized", shutdownId } });
  expect(await prisma.offlineWorkstation.findUnique({ where: { companyId: sync.companyId } })).toMatchObject({ pairedAt: null, publicKey: null });
});

it("при параллельной отвязке и повторной настройке выигрывает ровно одна операция", async () => {
  const f = await fixture("reactivation-race");
  const sync = await activate(f);
  const { shutdownId } = await requestDesktopShutdown(sync.companyId, f.user.id, sync.deviceId);
  expect(await sync.call({ kind: "shutdown-ack", shutdownId, format: sync.baseline.format, digest: sync.baseline.digest })).toMatchObject({ status: 200, body: { mode: "disabled" } });
  const [reset, detach] = await Promise.allSettled([
    sync.call({ kind: "reactivate-ready", shutdownId }),
    requestDesktopShutdown(sync.companyId, f.user.id, sync.deviceId, true),
  ]);
  if (reset.status !== "fulfilled") throw reset.reason;
  if (detach.status === "fulfilled") {
    expect(reset.value).toMatchObject({ status: 409 });
    expect(await sync.call({ kind: "reactivate-status", shutdownId })).toMatchObject({ status: 200, body: { mode: "disabled", detachRequested: true } });
    expect(await sync.call({ kind: "detach-ready", shutdownId })).toMatchObject({ status: 200, body: { mode: "detach-authorized" } });
    expect(await sync.call({ kind: "detach-finish", shutdownId })).toMatchObject({ status: 200, body: { mode: "detached" } });
    expect(await sync.call({ kind: "reactivate-ready", shutdownId })).toMatchObject({ status: 403 });
  } else {
    expect(reset.value).toMatchObject({ status: 200, body: { mode: "reactivation-authorized" } });
    expect(await sync.call({ kind: "reactivate-ready", shutdownId })).toMatchObject({ status: 200 });
    expect(await sync.call({ kind: "detach-finish", shutdownId })).toMatchObject({ status: 403 });
  }
});

it("параллельная выдача кода и подготовка старого ПК не отменяют новый код", async () => {
  const f = await fixture("reactivation-code-race");
  const sync = await activate(f);
  const { shutdownId } = await requestDesktopShutdown(sync.companyId, f.user.id, sync.deviceId);
  expect(await sync.call({ kind: "shutdown-ack", shutdownId, format: sync.baseline.format, digest: sync.baseline.digest })).toMatchObject({ status: 200, body: { mode: "disabled" } });
  const ready = { kind: "reactivate-ready", shutdownId };
  const [reset, { code }] = await Promise.all([
    sync.call(ready),
    issueWorkstationCode(sync.companyId, f.user.id),
  ]);
  expect(reset).toMatchObject({ status: 200, body: { mode: "reactivation-authorized" } });
  const fresh = generateKeyPairSync("ed25519");
  const publicKey = fresh.publicKey.export({ format: "der", type: "spki" }).toString("base64url");
  const signature = sign(null, Buffer.from(`autoremhubsto/workstation-pair/v1\n${code}\nPC`), fresh.privateKey).toString("base64url");
  expect(await pairWorkstation({ code, name: "PC", publicKey, signature })).toBe(true);
  expect(await sync.call(ready)).toMatchObject({ status: 200, body: { mode: "reactivation-authorized" } });
  expect(await prisma.offlineWorkstation.findUnique({ where: { companyId: sync.companyId } })).toMatchObject({ publicKey });
});

it("устаревшая команда не отключает другой резервный ПК", async () => {
  const f = await fixture("shutdown-stale-device");
  const sync = await activate(f);
  await expect(requestDesktopShutdown(sync.companyId, f.user.id, randomUUID(), true)).rejects.toThrow("Резервный ПК изменился");
  expect(await prisma.offlineDesktopSync.findUniqueOrThrow({ where: { companyId: sync.companyId } })).toMatchObject({
    deviceId: sync.deviceId, shutdownId: null, detachRequestedAt: null, leaseUntil: expect.any(Date),
  });
  const result = await requestDesktopShutdown(sync.companyId, f.user.id, sync.deviceId);
  expect(result.shutdownId).toBeTruthy();
});

it("отключение отзывает старый код снимка и запрещает загрузку по прежнему ключу", async () => {
  const f = await fixture("shutdown-replica");
  const sync = await activate(f);
  const code = await issueReplicaCode(sync.companyId, f.user.id);
  const desktopAsk = () => {
    const at = Date.now();
    const signature = sync.signature(JSON.stringify(["autoremhubsto/desktop-replica/v2", "snapshot", code, at, null]));
    return requestDesktopReplica({ code, at, format: desktopFormat, publicKey: sync.publicKey, signature });
  };
  const legacyAsk = () => {
    const at = Date.now();
    const signature = sync.signature(JSON.stringify(["autoremhubsto/replica/v1", "snapshot", sync.companyId, at, null]));
    return requestReplica(f.user.id, { companyId: sync.companyId, at, publicKey: sync.publicKey, signature });
  };
  expect(await desktopAsk()).toMatchObject({ status: 200 });
  expect(await legacyAsk()).toMatchObject({ status: 200 });
  const { shutdownId } = await requestDesktopShutdown(sync.companyId, f.user.id, sync.deviceId);
  expect(await prisma.offlineWorkstation.findUniqueOrThrow({ where: { companyId: sync.companyId } })).toMatchObject({
    replicaCodeHash: null, replicaCodeExpiry: null, replicaVerifiedAt: null,
  });
  await expect(issueReplicaCode(sync.companyId, f.user.id)).rejects.toThrow("новая привязка");
  expect(await desktopAsk()).toMatchObject({ status: 403 });
  expect(await legacyAsk()).toMatchObject({ status: 409 });
  expect(await sync.call({ kind: "shutdown-ack", shutdownId, digest: sync.baseline.digest, format: sync.baseline.format })).toMatchObject({ status: 200, body: { mode: "disabled" } });
  expect(await legacyAsk()).toMatchObject({ status: 409 });
});

it("запрос отключения во время сверки присутствует в ответе finish", async () => {
  const f = await fixture("shutdown-finish-race");
  const sync = await activate(f);
  await sync.expire();
  const id = randomUUID();
  const reply = await sync.call({ kind: "sync", id, baseline: sync.baseline, local: sync.baseline, proof: sync.proof });
  if (reply.status !== 200 || !("digest" in reply.body)) throw new Error("Missing sync result");
  const { shutdownId } = await requestDesktopShutdown(sync.companyId, f.user.id, sync.deviceId);
  const finish = { kind: "finish", id, digest: reply.body.digest };
  expect(await sync.call(finish)).toMatchObject({ status: 200, body: { mode: "online", shutdownId } });
  expect(await sync.call({ kind: "shutdown-ack", shutdownId, digest: reply.body.digest })).toMatchObject({ status: 200, body: { mode: "disabled" } });
});

it("локальный finish сохраняет позднее отключение и не открывает запись даже без сети", async () => {
  const f = await fixture("local-finish-fence");
  const companyId = f.company.id;
  const deviceId = randomUUID(), id = randomUUID(), shutdownId = randomUUID();
  const snapshot = await prisma.$transaction(tx => readReplica(tx, companyId, desktopFormat));
  await prisma.offlineDesktopSync.create({ data: {
    companyId, deviceId, localMode: "SENDING", lastSyncId: id, lastSyncDigest: snapshot.digest,
    checkpoint: { snapshot, proof: "checkpoint" },
  } });
  const directory = await mkdtemp(join(tmpdir(), "sto-finish-test-"));
  const keyFile = join(directory, "workstation-key.pem");
  try {
    await writeFile(keyFile, generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }));
    await writeFile(join(directory, "workstation-key.scope"), "scoped-key-v1");
    vi.stubEnv("STO_LOCAL_RUNTIME", "1");
    vi.stubEnv("STO_LOCAL_KEY_FILE", keyFile);
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ mode: "online", shutdownId })));
    expect(await pollDesktop()).toMatchObject({ mode: "waiting" });
    expect(await prisma.offlineDesktopSync.findUniqueOrThrow({ where: { companyId } })).toMatchObject({
      localMode: "DISABLED", shutdownId, lastSyncId: null, lastSyncDigest: null,
    });
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
    expect(await pollDesktop()).toMatchObject({ mode: "waiting" });
    expect(await prisma.offlineDesktopSync.findUniqueOrThrow({ where: { companyId } })).toMatchObject({ localMode: "DISABLED", shutdownId });
    const { token } = await createSession(f.user.id, companyId);
    expect(await resolveSession(token)).toMatchObject({ cloudReadOnly: true });
    await expect(prisma.workOrder.update({ where: { id: f.order.id }, data: { reason: "Запрещено" } })).rejects.toThrow("STO_OFFLINE_READ_ONLY");
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await rm(directory, { recursive: true, force: true });
  }
});


async function resetInput(companyId: string) {
  const preview = await getPlatformOfflineReset(companyId);
  if (!preview?.available) throw new Error("Reset preview missing");
  return {
    token: preview.token, reason: "Альфа-тест: локальная копия выведена из эксплуатации",
    confirmation: "СБРОС", stopped: "yes", administratorPassword: "password123",
  };
}

async function platformResetAdministrator() {
  const f = await fixture("reset-admin");
  await prisma.user.update({
    where: { id: f.user.id },
    data: { platformAdmin: true, email: "top87_87@mail.ru" },
  });
  return f.user.id;
}

it("аварийный сброс требует администратора, пароль, явное подтверждение и истёкшее разрешение ПК", async () => {
  const a = await fixture("alpha");
  const adminId = await platformResetAdministrator();
  const sync = await activate(a);
  const input = await resetInput(a.company.id);
  await expect(emergencyResetOfflineReserve(a.company.id, a.user.id, input)).rejects.toThrow("только администратору платформы");
  await prisma.user.update({ where: { id: a.user.id }, data: { platformAdmin: true } });
  await expect(emergencyResetOfflineReserve(a.company.id, a.user.id, input)).rejects.toThrow("только администратору платформы");
  await expect(emergencyResetOfflineReserve(a.company.id, adminId, { ...input, administratorPassword: "wrong" })).rejects.toThrow("пароль");
  await expect(emergencyResetOfflineReserve(a.company.id, adminId, { ...input, stopped: null })).rejects.toThrow("Подтвердите остановку");
  await expect(emergencyResetOfflineReserve(a.company.id, adminId, { ...input, confirmation: "сброс" })).rejects.toThrow("Введите слово СБРОС");
  await expect(emergencyResetOfflineReserve(a.company.id, adminId, input)).rejects.toThrow("Разрешение резервного ПК ещё действует");
  expect(await prisma.offlineEmergencyReset.count()).toBe(0);
  expect(await prisma.offlineWorkstation.findUnique({ where: { companyId: a.company.id } })).toMatchObject({ publicKey: sync.publicKey });

  await sync.expire();
  await expect(emergencyResetOfflineReserve(a.company.id, adminId, input)).rejects.toThrow("Состояние резерва изменилось");
  const fresh = await resetInput(a.company.id);
  vi.stubEnv("STO_LOCAL_RUNTIME", "1");
  try {
    await expect(emergencyResetOfflineReserve(a.company.id, adminId, fresh)).rejects.toThrow("только на сервере");
    expect(await getPlatformOfflineReset(a.company.id)).toBeNull();
  } finally {
    vi.unstubAllEnvs();
  }
  expect(await prisma.offlineEmergencyReset.count()).toBe(0);
});

it("аварийный сброс снимает блокировку только целевой СТО, сохраняет серверные данные, отзывает ключ и не подделывает подтверждение shutdown", async () => {
  const a = await fixture("alpha"), b = await fixture("beta");
  const adminId = await platformResetAdministrator();
  const sync = await activate(a), other = await activate(b);
  await sync.expire();
  await other.expire();
  // Prepare an interrupted sync with unresolved shutdown/detach. The business
  // records already present on the server remain canonical after the reset.
  const { shutdownId } = await requestDesktopShutdown(a.company.id, a.user.id, sync.deviceId, true);
  await prisma.offlineReserve.update({ where: { companyId: a.company.id }, data: { phase: "SYNCING" } });
  const session = await createSession(a.user.id, a.company.id);
  const before = await sync.read();
  const otherState = await prisma.offlineDesktopSync.findUniqueOrThrow({ where: { companyId: b.company.id } });
  const otherBefore = await other.read();
  expect((await resolveSession(session.token))?.cloudReadOnly).toBe(true);
  const input = await resetInput(a.company.id);
  const results = await Promise.allSettled([
    emergencyResetOfflineReserve(a.company.id, adminId, input),
    emergencyResetOfflineReserve(a.company.id, adminId, input),
  ]);
  expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
  const rejected = results.find(result => result.status === "rejected");
  expect(rejected?.status === "rejected" && String(rejected.reason)).toContain("Состояние резерва изменилось");
  expect(await prisma.offlineEmergencyReset.findMany()).toMatchObject([{
    companyId: a.company.id, actorUserId: adminId, reason: input.reason,
    previousPhase: "SYNCING", previousShutdownId: shutdownId,
    deviceId: sync.deviceId, retiredKeyCount: 1,
  }]);
  expect(await prisma.offlineReserve.findUnique({ where: { companyId: a.company.id } })).toMatchObject({
    phase: "ONLINE", masterMembershipId: a.member.id,
  });
  expect(await prisma.offlineWorkstation.findUnique({ where: { companyId: a.company.id } })).toBeNull();
  expect(await prisma.offlineDesktopSync.findUnique({ where: { companyId: a.company.id } })).toBeNull();
  expect(await prisma.offlineRetiredKey.findUnique({ where: { companyId_publicKey: { companyId: a.company.id, publicKey: sync.publicKey } } })).toMatchObject({
    deviceId: null, shutdownId: null,
  });
  expect(await prisma.offlineDetachReceipt.count()).toBe(0);
  expect(await sync.read()).toEqual(before);
  expect(await other.read()).toEqual(otherBefore);
  expect(await prisma.offlineDesktopSync.findUnique({ where: { companyId: b.company.id } })).toEqual(otherState);
  expect((await resolveSession(session.token))?.cloudReadOnly).toBe(false);
  await expect(prisma.workOrder.update({ where: { id: a.order.id }, data: { reason: "Работа в облаке восстановлена" } })).resolves.toBeDefined();
  await expect(prisma.workOrder.update({ where: { id: b.order.id }, data: { reason: "Не должна пройти" } })).rejects.toThrow("STO_OFFLINE_READ_ONLY");

  for (const operation of [
    { kind: "pulse", digest: before.digest, initialized: true },
    { kind: "shutdown-ack", shutdownId, digest: before.digest },
    { kind: "reactivate-status", shutdownId },
    { kind: "reactivate-ready", shutdownId },
    { kind: "detach-finish", shutdownId },
  ]) {
    expect(await sync.call(operation)).toEqual({ status: 403 });
    expect((await sync.transport(operation)).status).toBe(403);
  }
  const { code } = await issueWorkstationCode(a.company.id, a.user.id);
  const message = `autoremhubsto/workstation-pair/v1\n${code}\nСтарый ПК`;
  expect(await pairWorkstation({
    code, name: "Старый ПК", publicKey: sync.publicKey, signature: sync.signature(message),
  })).toBe(false);
  const freshKey = generateKeyPairSync("ed25519");
  const freshPublicKey = freshKey.publicKey.export({ format: "der", type: "spki" }).toString("base64url");
  expect(await pairWorkstation({
    code, name: "Новый ПК", publicKey: freshPublicKey,
    signature: sign(null, Buffer.from(`autoremhubsto/workstation-pair/v1\n${code}\nНовый ПК`), freshKey.privateKey).toString("base64url"),
  })).toBe(true);
  const current = await getPlatformOfflineReset(a.company.id);
  expect(current?.available).toBe(false);
  expect(current?.lastReset).toMatchObject({ actorUserId: adminId, previousPhase: "SYNCING" });
  await expect(emergencyResetOfflineReserve(a.company.id, adminId, input)).rejects.toThrow("Состояние резерва изменилось");
  expect(await prisma.offlineWorkstation.findUnique({ where: { companyId: a.company.id } })).toMatchObject({ publicKey: freshPublicKey });
});

it("аварийный сброс не снимает независимую платформенную блокировку", async () => {
  const a = await fixture("alpha");
  const adminId = await platformResetAdministrator();
  await setOfflineMaster(a.company.id, a.user.id, a.member.id);
  await prisma.offlineReserve.update({ where: { companyId: a.company.id }, data: { phase: "OFFLINE" } });
  const blockedAt = new Date();
  await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT set_config('sto.platform_company', ${a.company.id}, true)`;
    await tx.company.update({ where: { id: a.company.id }, data: { platformBlockedAt: blockedAt } });
  });
  await emergencyResetOfflineReserve(a.company.id, adminId, await resetInput(a.company.id));
  expect(await prisma.company.findUnique({ where: { id: a.company.id } })).toMatchObject({ platformBlockedAt: blockedAt });
  expect(await prisma.offlineReserve.findUnique({ where: { companyId: a.company.id } })).toMatchObject({ phase: "ONLINE" });
  await expect(prisma.workOrder.update({ where: { id: a.order.id }, data: { reason: "Нельзя" } })).rejects.toThrow("STO_OFFLINE_READ_ONLY");
});
