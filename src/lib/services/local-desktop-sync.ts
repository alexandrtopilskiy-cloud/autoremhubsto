import { randomUUID, createPublicKey, type KeyObject } from "node:crypto";
import { gzip as compress } from "node:zlib";
import { promisify } from "node:util";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../db";
import { UserError } from "../errors";
import { deviceProof, workstationKey } from "./local-cabinet";
import { applyReplica, syncSnapshotSchema } from "./desktop-merge";
import { hashSyncPayload, syncMessage } from "./desktop-sync";
import { readReplica, desktopFormat, replicaFormat } from "./offline-replica";
import { lockReserve } from "./offline-reserve";

const gzip = promisify(compress);
const cloudURL = "https://sto.autoremhub.ru/api/offline/workstation/sync";
const deadline = 75_000;
const options = { maxWait: 15_000, timeout: 180_000 };
const checkpointSchema = z.object({ snapshot: syncSnapshotSchema, proof: z.string().optional() });
const onlineReply = z.object({
  branchPrefix: z.string().regex(/^[A-Z0-9]{2,8}$/).nullable().optional(),
  shutdownId: z.string().uuid().optional(),
  mode: z.literal("online"), digest: z.string(), proof: z.string(), snapshot: syncSnapshotSchema.optional(),
});

class SyncConflict extends UserError {}

class ConnectionUnavailable extends Error {
  constructor(operation: string, error: unknown) {
    const cause = error instanceof Error ? error.cause : undefined;
    const code = cause && typeof cause === "object" && "code" in cause ? String(cause.code) : "";
    const reason = error instanceof Error && error.name === "TimeoutError" ? "тайм-аут"
      : /^[A-Z0-9_]{2,64}$/.test(code) ? code : "обрыв связи";
    const stage = operation === "pulse" ? "сверка" : operation === "probe" ? "проверка связи"
      : operation === "sync" ? "передача изменений" : "подтверждение";
    super(`Сервер синхронизации не ответил (${stage}, ${reason}).`);
  }
}

async function cloudRequest(companyId: string, deviceId: string, operation: { kind: string; [key: string]: unknown }, signingKey?: KeyObject) {
  const key = signingKey ?? await workstationKey(false);
  const unsigned = { companyId, deviceId, at: Date.now(), payload: JSON.stringify(operation) };
  const proof = deviceProof(key, syncMessage(unsigned));
  const body = await gzip(unsigned.payload);
  if (body.length > 64 * 1024 * 1024) throw new UserError("Пакет синхронизации превышает 64 МБ. Локальные правки сохранены.");
  let response: Response;
  try {
    response = await fetch(cloudURL, { method: "POST", redirect: "error", signal: AbortSignal.timeout(operation.kind === "sync" ? 235_000 : operation.kind === "probe" ? 4_000 : 60_000),
      headers: {
        "Content-Type": "application/json", "Content-Encoding": "gzip",
        "x-sto-company": companyId, "x-sto-device": deviceId, "x-sto-at": String(unsigned.at),
        "x-sto-key": proof.publicKey, "x-sto-proof": proof.signature, "x-sto-payload-hash": hashSyncPayload(unsigned.payload),
      }, body, cache: "no-store" });
  } catch (error) {
    throw new ConnectionUnavailable(operation.kind, error);
  }
  if (!response.ok) {
    const problem = await response.json().catch(() => null);
    if (response.status === 409 && problem?.conflict && typeof problem.error === "string") throw new SyncConflict(problem.error);
    throw new UserError(problem?.error ?? `Сервер отклонил синхронизацию (HTTP ${response.status}).`);
  }
  let bodyText: string;
  try {
    bodyText = await response.text();
  } catch (error) {
    throw new ConnectionUnavailable(operation.kind, error);
  }
  return JSON.parse(bodyText) as unknown;
}

// Only the desktop main process may drive this poll. Keep attempts serialized
// and use the monotonic clock to wait out earlier requests that may have arrived.
type ShutdownIdentity = { companyId: string; deviceId: string; shutdownId: string; publicKey: string };
let active: Promise<{ mode: string; error?: string; reactivationReady?: ShutdownIdentity; detach?: ShutdownIdentity }> | undefined;
let outage: { deviceId: string; since: number } | undefined;
export function pollDesktop() {
  active ??= tick().finally(() => { active = undefined; });
  return active;
}

async function tick() {
  const company = await prisma.company.findFirst({ select: { id: true, desktopSync: true } });
  if (!company) return { mode: "setup" };
  const companyId = company.id;
  let state = company.desktopSync ?? await prisma.offlineDesktopSync.create({
    data: { companyId, deviceId: randomUUID(), localMode: "READY" },
  });
  const saved = checkpointSchema.safeParse(state.checkpoint);
  const known = saved.success ? saved.data : undefined;
  if (state.checkpoint && !known) return { mode: "error", error: "Не удалось прочитать контрольную копию. Данные сохранены." };
  // Always finish an interrupted upload in its original format. A clean READY
  // checkpoint can advance to the new format on the next authenticated pulse.
  const format = known?.snapshot.format ?? replicaFormat;
  const read = () => prisma.$transaction(tx => readReplica(tx, companyId, format), {
    ...options, isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
  });

  if (outage?.deviceId !== state.deviceId) outage = undefined;

  let sending = state.localMode === "SENDING";
  const finish = async (id: string, digest: string) => {
    const reply = z.object({ mode: z.literal("online"), shutdownId: z.string().uuid().optional() }).parse(
      await cloudRequest(companyId, state.deviceId, { kind: "finish", id, digest, format }),
    );
    if (reply.shutdownId && state.shutdownId && reply.shutdownId !== state.shutdownId) throw new UserError("Не совпадает идентификатор отключения.");
    // A shutdown may be requested after the upload reply but before finish.
    // Persist the fence before ever advertising local readiness again.
    const shutdownId = reply.shutdownId ?? state.shutdownId;
    await prisma.$transaction(async tx => {
      await lockReserve(tx, companyId);
      const changed = await tx.offlineDesktopSync.updateMany({
        where: { companyId, deviceId: state.deviceId, localMode: "SENDING", lastSyncId: id, lastSyncDigest: digest },
        data: { localMode: shutdownId ? "DISABLED" : "READY", shutdownId, lastSyncId: null, lastSyncDigest: null },
      });
      if (!changed.count) throw new UserError("Состояние локальной базы изменилось. Повторяем проверку.");
    }, options);
    return shutdownId;
  };

  try {
    if (state.localMode === "DISABLED") {
      if (!state.shutdownId) throw new UserError("Отсутствует идентификатор отключения.");
      const signingKey = await workstationKey(false);
      const publicKey = createPublicKey(signingKey).export({ type: "spki", format: "der" }).toString("base64url");
      const status = await cloudRequest(companyId, state.deviceId, { kind: "reactivate-status", shutdownId: state.shutdownId }, signingKey);
      const pending = z.object({ mode: z.literal("shutdown-pending"), shutdownId: z.string().uuid() }).safeParse(status);
      if (pending.success && pending.data.shutdownId !== state.shutdownId) throw new UserError("Не совпадает идентификатор отключения.");
      const snapshot = await read();
      const reply = pending.success
        ? await cloudRequest(companyId, state.deviceId, { kind: "shutdown-ack", shutdownId: state.shutdownId, format, digest: snapshot.digest }, signingKey)
        : status;
      const refresh = z.object({ mode: z.literal("shutdown-refresh"), shutdownId: z.string().uuid(), snapshot: syncSnapshotSchema }).safeParse(reply);
      if (refresh.success) {
        if (refresh.data.shutdownId !== state.shutdownId || refresh.data.snapshot.companyId !== companyId || refresh.data.snapshot.format !== format) {
          throw new UserError("Некорректный снимок отключения.");
        }
        await prisma.$transaction(async tx => {
          await lockReserve(tx, companyId);
          const current = await tx.offlineDesktopSync.findUniqueOrThrow({ where: { companyId } });
          if (current.localMode !== "DISABLED" || current.shutdownId !== state.shutdownId) throw new UserError("Состояние отключения изменилось.");
          const before = await readReplica(tx, companyId, format);
          if (before.digest !== snapshot.digest) throw new UserError("Локальная база изменилась. Данные сохранены.");
          const updated = await applyReplica(tx, before, refresh.data.snapshot, true);
          if (updated.digest !== refresh.data.snapshot.digest) throw new UserError("Сверка снимка не прошла.");
          await tx.offlineDesktopSync.update({ where: { companyId }, data: { checkpoint: { snapshot: updated } } });
        }, options);
        return { mode: "waiting", error: "Повторяем подтверждение отключения." };
      }
      const result = z.object({ mode: z.literal("disabled"), shutdownId: z.string().uuid(), detachRequested: z.boolean().optional() }).parse(reply);
      if (result.shutdownId !== state.shutdownId) throw new UserError("Не совпадает идентификатор отключения.");
      // On the local replica only, leaseUntil remains unused. Record the verified
      // cloud acknowledgement separately from the initial local write fence.
      await prisma.offlineDesktopSync.updateMany({
        where: { companyId, deviceId: state.deviceId, localMode: "DISABLED", shutdownId: result.shutdownId, shutdownRequestedAt: null },
        data: { shutdownRequestedAt: new Date() },
      });
      if (result.detachRequested) {
        const authorization = z.object({ mode: z.literal("detach-authorized"), shutdownId: z.string().uuid() }).parse(
          await cloudRequest(companyId, state.deviceId, { kind: "detach-ready", shutdownId: result.shutdownId }, signingKey),
        );
        if (authorization.shutdownId !== result.shutdownId) throw new UserError("Не совпадает идентификатор отвязки.");
        return { mode: "detach-authorized", detach: { companyId, deviceId: state.deviceId, shutdownId: result.shutdownId, publicKey } };
      }
      return { mode: "disabled", reactivationReady: { companyId, deviceId: state.deviceId, shutdownId: result.shutdownId, publicKey } };
    }
    if (state.localMode === "READY" && outage && known?.proof && format === desktopFormat) {
      const since = outage.since;
      // A probe never extends the server lease. Retry even during the safety pause,
      // otherwise a brief interruption forces a completely unnecessary offline cycle.
      try {
        await cloudRequest(companyId, state.deviceId, { kind: "probe" });
        outage = undefined;
      } catch (error) {
        if (!(error instanceof ConnectionUnavailable) || performance.now() - since < deadline) throw error;
        await prisma.$transaction(async tx => {
          await lockReserve(tx, companyId);
          const changed = await tx.offlineDesktopSync.updateMany({
            where: { companyId, deviceId: state.deviceId, localMode: "READY" }, data: { localMode: "EDIT" },
          });
          if (!changed.count) throw new UserError("Состояние локальной базы изменилось. Повторяем проверку.");
        }, options);
        outage = undefined;
        return { mode: "offline" };
      }
    }
    if (state.localMode === "SENDING" && state.lastSyncId && state.lastSyncDigest) {
      const shutdownId = await finish(state.lastSyncId, state.lastSyncDigest);
      outage = undefined;
      return { mode: !shutdownId && format === desktopFormat ? "online" : "waiting" };
    }
    let reply: unknown;
    let sentId: string | undefined;
    if (state.localMode === "READY") {
      const snapshot = await read();
      if (known && snapshot.digest !== known.snapshot.digest) {
        throw new UserError("Обнаружены локальные правки до включения резерва. Исходные данные сохранены.");
      }
      reply = await cloudRequest(companyId, state.deviceId, {
        kind: "pulse", format: known ? desktopFormat : format, digest: snapshot.digest, initialized: !!known,
      });
      if (z.object({ mode: z.literal("blocked") }).safeParse(reply).success) {
        // The cloud explicitly confirmed that its write lease has expired.
        if (known?.proof && format === desktopFormat) {
          await prisma.offlineDesktopSync.update({ where: { companyId }, data: { localMode: "EDIT" } });
          return { mode: "offline" };
        }
        // Recover if an initial lease was committed but its response was lost.
        state = await prisma.offlineDesktopSync.update({
          where: { companyId }, data: { localMode: "SENDING", lastSyncId: randomUUID() },
        });
      }
    }

    if (state.localMode === "EDIT" || state.localMode === "SENDING") {
      // Probe first: do not close the offline editor while connectivity is down.
      if (state.localMode === "EDIT") {
        const probe = await cloudRequest(companyId, state.deviceId, { kind: "probe" });
        if (!z.object({ mode: z.literal("blocked") }).safeParse(probe).success) {
          throw new UserError("Сервер ещё открыт для записи. Локальные правки сохранены.");
        }
      }
      const batch = await prisma.$transaction(async tx => {
        await lockReserve(tx, companyId);
        const savedState = await tx.offlineDesktopSync.findUniqueOrThrow({ where: { companyId } });
        const id = savedState.lastSyncId ?? randomUUID();
        if (savedState.localMode !== "SENDING" || !savedState.lastSyncId) {
          await tx.offlineDesktopSync.update({ where: { companyId }, data: { localMode: "SENDING", lastSyncId: id } });
        }
        return { id, local: await readReplica(tx, companyId, format) };
      }, options);
      sending = true;
      sentId = batch.id;
      reply = await cloudRequest(companyId, state.deviceId, {
        kind: "sync", ordered: true, ...batch, baseline: known?.snapshot ?? batch.local, proof: known?.proof,
      });
    }

    // Never allow local edits while the cloud is writable. Save the acknowledged
    // base and all fetched rows in the same transaction before advertising readiness.
    const result = onlineReply.parse(reply);
    await prisma.$transaction(async tx => {
      await lockReserve(tx, companyId);
      const incoming = result.snapshot?.format ?? format;
      if (incoming !== format && (sentId || incoming !== desktopFormat)) throw new UserError("Несовместимый формат снимка.");
      const current = await readReplica(tx, companyId, incoming);
      if (incoming !== format && result.snapshot) checkUpgrade(current, result.snapshot);
      const snapshot = result.snapshot ? await applyReplica(tx, current, result.snapshot, true) : current;
      if (snapshot.digest !== result.digest) throw new UserError("Сверка локальной базы не прошла.");
      await tx.offlineDesktopSync.update({
        where: { companyId },
        data: {
          localMode: sentId ? "SENDING" : result.shutdownId ? "DISABLED" : "READY",
          shutdownId: result.shutdownId ?? null,
          lastSyncId: sentId ?? null,
          lastSyncDigest: sentId ? result.digest : null,
          checkpoint: { snapshot, proof: result.proof, branchPrefix: result.branchPrefix ?? null },
        },
      });
    }, options);
    if (sentId) {
      state = await prisma.offlineDesktopSync.findUniqueOrThrow({ where: { companyId } });
      if (await finish(sentId, result.digest)) {
        return { mode: "waiting", error: "Подтверждаем отключение автоматического резерва." };
      }
    }
    if (result.shutdownId) {
      await prisma.$transaction(async tx => {
        await lockReserve(tx, companyId);
        await tx.offlineDesktopSync.update({ where: { companyId }, data: { localMode: "DISABLED", shutdownId: result.shutdownId } });
      }, options);
      return { mode: "waiting", error: "Подтверждаем отключение автоматического резерва." };
    }
    if ((result.snapshot?.format ?? format) !== desktopFormat) return { mode: "waiting", error: "Обновляем формат локальной копии. Оставьте интернет включённым." };
    outage = undefined;
    return { mode: "online" };
  } catch (error) {
    if (!(error instanceof ConnectionUnavailable)) {
      outage = undefined;
      if (error instanceof SyncConflict) return { mode: "conflict", error: error.message };
      return { mode: "error", error: error instanceof UserError ? error.message : "Сверка не завершена. Локальные данные сохранены." };
    }
    if (state.localMode === "DISABLED") return { mode: "waiting", error: error.message };
    if (sending) return { mode: "waiting", error: error.message + " Передача не завершена. Изменения сохранены на ПК." };
    if (state.localMode === "EDIT") return { mode: "offline", error: error.message };
    if (format !== desktopFormat) return { mode: "error", error: "После обновления подключите ПК к интернету для сверки локальной базы." };
    if (!known?.proof) return { mode: "waiting", error: error.message + " Первая сверка не завершена. Для активации резерва нужен интернет." };
    const now = performance.now();
    outage ??= { deviceId: state.deviceId, since: now };
    const seconds = Math.max(0, Math.ceil((deadline - (now - outage.since)) / 1000));
    return { mode: "waiting", error: error.message + ` До проверки права записи на ПК около ${seconds} с.` };
  }
}

// Older bundles could store new UI fields locally without including them in v1.
// Never overwrite a non-empty local value which has no common signed baseline.
export function checkUpgrade(local: z.infer<typeof syncSnapshotSchema>, remote: z.infer<typeof syncSnapshotSchema>) {
  const columns: Record<string, string[]> = {
    Client: ["personLastName", "personFirstName", "personMiddleName", "legalForm", "registeredName"],
    WorkOrderWork: ["unitNormHours", "multiplicity"],
    WorkOrderItem: ["unit", "note"],
    RecommendationDocument: [],
    RecommendationLine: [],
  };
  for (const { table, rows } of local.tables) {
    const fields = columns[table];
    if (!fields) continue;
    const cloud = new Map(remote.tables.find(t => t.table === table)?.rows.map(raw => [JSON.parse(raw).id, raw]));
    for (const raw of rows) {
      const row = JSON.parse(raw);
      const other = cloud.get(row.id);
      if (raw === other) continue;
      const saved = other ? JSON.parse(other) : {};
      if (!fields.length || fields.some(key => row[key] != null && row[key] !== saved[key])) {
        throw new UserError("В старой копии есть несверенные данные (" + table + "). Обновление снимка приостановлено, данные сохранены.");
      }
    }
  }
}
