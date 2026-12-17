import { createHash, createHmac, createPublicKey, randomBytes, timingSafeEqual, verify } from "node:crypto";
import { z } from "zod";
import { prisma } from "../db";
import { OFFLINE_CONFLICT_MESSAGE, UserError } from "../errors";
import { applyReplica, reconcileReplica, syncSnapshotSchema } from "./desktop-merge";
import { readReplica, replicaRequestSchema, desktopFormat, replicaFormat } from "./offline-replica";
import { pendingReview } from "./sync-review";
import { lockReserve, retireDisabledPairing } from "./offline-reserve";
import { ARH_REPLICA_UNSUPPORTED, hasArhReservationHistory } from "./arh-offline-fence";

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const proofSchema = digest;
const uuid = z.string().uuid();
export const leaseDuration = 45_000;
const format = z.literal([replicaFormat, desktopFormat]).default(replicaFormat);
const operations = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("pulse"), format, digest, initialized: z.boolean() }),
  z.object({ kind: z.literal("probe") }),
  z.object({ kind: z.literal("shutdown-ack"), shutdownId: uuid, format, digest }),
  z.object({ kind: z.literal("reactivate-status"), shutdownId: uuid }),
  z.object({ kind: z.literal("reactivate-ready"), shutdownId: uuid }),
  z.object({ kind: z.literal("detach-ready"), shutdownId: uuid }),
  z.object({ kind: z.literal("detach-finish"), shutdownId: uuid }),
  z.object({ kind: z.literal("finish"), format, id: uuid, digest }),
  z.object({ kind: z.literal("sync"), id: uuid, ordered: z.boolean().optional(), proof: proofSchema.optional(), baseline: syncSnapshotSchema, local: syncSnapshotSchema }),
]);
export const desktopSyncRequest = replicaRequestSchema.omit({ digest: true }).extend({
  deviceId: uuid,
  payload: z.string(),
});
type Request = z.infer<typeof desktopSyncRequest>;

export const desktopSyncEnvelope = desktopSyncRequest.omit({ payload: true }).extend({ payloadHash: digest });
type Envelope = z.infer<typeof desktopSyncEnvelope>;

export function hashSyncPayload(payload: string) {
  return createHash("sha256").update(payload).digest("hex");
}

function envelopeMessage(input: { companyId: string; deviceId: string; at: number; payloadHash: string }) {
  return JSON.stringify(["autoremhubsto/desktop-sync/v1", input.companyId, input.deviceId, input.at, input.payloadHash]);
}

export function syncMessage(input: { companyId: string; deviceId: string; at: number; payload: string }) {
  return envelopeMessage({ ...input, payloadHash: hashSyncPayload(input.payload) });
}

function validEnvelope(envelope: Envelope) {
  try {
    if (Math.abs(Date.now() - envelope.at) > 240_000) return false;
    const key = createPublicKey({ key: Buffer.from(envelope.publicKey, "base64url"), type: "spki", format: "der" });
    return key.asymmetricKeyType === "ed25519" &&
      verify(null, Buffer.from(envelopeMessage(envelope)), key, Buffer.from(envelope.signature, "base64url"));
  } catch {
    return false;
  }
}

export async function authorizeSyncEnvelope(envelope: Envelope) {
  if (!validEnvelope(envelope)) return 401;
  const workstation = await prisma.offlineWorkstation.findUnique({
    where: { companyId: envelope.companyId },
    select: { pairedAt: true, publicKey: true, reserve: { select: { master: { select: { role: true, platformBlockedAt: true } }, company: { select: { platformBlockedAt: true } } } } },
  });
  if (workstation?.pairedAt && workstation.publicKey === envelope.publicKey && workstation.reserve.master.role === "OWNER" && !workstation.reserve.master.platformBlockedAt && !workstation.reserve.company.platformBlockedAt) return 200;
  // A retired key can access only its exact reactivation status/authorization,
  // never snapshots, writes, lease renewal, or a different device/shutdown.
  const retired = await prisma.offlineRetiredKey.findUnique({
    where: { companyId_publicKey: { companyId: envelope.companyId, publicKey: envelope.publicKey } },
  });
  if (retired?.deviceId === envelope.deviceId && retired.shutdownId &&
      ["reactivate-status", "reactivate-ready"].some(kind =>
        hashSyncPayload(JSON.stringify({ kind, shutdownId: retired.shutdownId })) === envelope.payloadHash)) return 200;
  // Only allow the exact small receipt retry through the envelope gate.
  const receipts = await prisma.offlineDetachReceipt.findMany({
    where: { companyId: envelope.companyId, deviceId: envelope.deviceId, publicKey: envelope.publicKey },
    select: { shutdownId: true },
  });
  return receipts.some(receipt => hashSyncPayload(JSON.stringify({ kind: "detach-finish", shutdownId: receipt.shutdownId })) === envelope.payloadHash) ? 200 : 403;
}

function signBaseline(secret: string, companyId: string, deviceId: string, digest: string) {
  return createHmac("sha256", secret).update(JSON.stringify([companyId, deviceId, digest])).digest("hex");
}

export async function requestDesktopSync(request: Request) {
  if (!validEnvelope({ ...request, payloadHash: hashSyncPayload(request.payload) })) return { status: 401 } as const;

  let decoded: unknown;
  try { decoded = JSON.parse(request.payload); } catch { return { status: 400 } as const; }
  const operation = operations.safeParse(decoded);
  if (!operation.success) return { status: 400 } as const;
  const input = operation.data;
  const freshness = input.kind === "sync" ? 240_000 : 10_000;
  const { companyId, deviceId } = request;
  return prisma.$transaction(async tx => {
    await lockReserve(tx, companyId);
    if (Math.abs(Date.now() - request.at) > freshness) return { status: 401 } as const;
    if (input.kind === "reactivate-status" || input.kind === "reactivate-ready") {
      const retired = await tx.offlineRetiredKey.findUnique({
        where: { companyId_publicKey: { companyId, publicKey: request.publicKey } },
      });
      if (retired) {
        if (retired.deviceId !== deviceId || retired.shutdownId !== input.shutdownId) return { status: 403 } as const;
        return input.kind === "reactivate-ready"
          ? { status: 200, body: { mode: "reactivation-authorized", shutdownId: input.shutdownId } } as const
          : { status: 200, body: { mode: "disabled", shutdownId: input.shutdownId, detachRequested: false } } as const;
      }
    }
    if (input.kind === "detach-finish") {
      const receipt = await tx.offlineDetachReceipt.findUnique({ where: { shutdownId: input.shutdownId } });
      if (receipt) {
        if (receipt.companyId !== companyId || receipt.deviceId !== deviceId || receipt.publicKey !== request.publicKey) return { status: 403 } as const;
        return { status: 200, body: { mode: "detached", shutdownId: input.shutdownId } } as const;
      }
    }
    const workstation = await tx.offlineWorkstation.findUnique({
      where: { companyId },
      select: { pairedAt: true, publicKey: true,
        reserve: { select: { phase: true, master: { select: { role: true, platformBlockedAt: true } }, company: { select: { platformBlockedAt: true } } } } },
    });
    if (!workstation?.pairedAt || workstation.publicKey !== request.publicKey || workstation.reserve.master.role !== "OWNER" || workstation.reserve.master.platformBlockedAt || workstation.reserve.company.platformBlockedAt) {
      return { status: 403 } as const;
    }
    const state = await tx.offlineDesktopSync.findUnique({ where: { companyId } });
    if (state && (state.deviceId !== deviceId || state.publicKey !== request.publicKey)) {
      return { status: 403 } as const;
    }

    // Resolve the reactivation/detach race under the same tenant lock as code issuance.
    if (input.kind === "reactivate-status" || input.kind === "reactivate-ready") {
      if (!state?.shutdownId || input.shutdownId !== state.shutdownId || state.localMode !== null) return { status: 409 } as const;
      if (state.leaseUntil !== null || workstation.reserve.phase !== "ONLINE") {
        return input.kind === "reactivate-status"
          ? { status: 200, body: { mode: "shutdown-pending", shutdownId: input.shutdownId } } as const
          : { status: 409 } as const;
      }
      if (input.kind === "reactivate-status") {
        return { status: 200, body: { mode: "disabled", shutdownId: input.shutdownId, detachRequested: !!state.detachRequestedAt } } as const;
      }
      if (state.detachRequestedAt) return { status: 409 } as const;
      await retireDisabledPairing(tx, { companyId, deviceId, publicKey: request.publicKey, shutdownId: input.shutdownId });
      return { status: 200, body: { mode: "reactivation-authorized", shutdownId: input.shutdownId } } as const;
    }

    // A completed shutdown retains the pairing but cannot renew a lease.
    if (state?.shutdownId && state.leaseUntil === null) {
      if (input.kind === "shutdown-ack" && input.shutdownId !== state.shutdownId) return { status: 409 } as const;
      if (input.kind === "detach-ready" || input.kind === "detach-finish") {
        if (!state.detachRequestedAt || input.shutdownId !== state.shutdownId ||
            workstation.reserve.phase !== "ONLINE") return { status: 409 } as const;
        if (input.kind === "detach-finish") {
          await tx.offlineDetachReceipt.create({ data: { shutdownId: input.shutdownId, companyId, deviceId, publicKey: request.publicKey } });
          await tx.offlineDesktopSync.delete({ where: { companyId } });
          await tx.offlineWorkstation.deleteMany({ where: { companyId } });
          return { status: 200, body: { mode: "detached", shutdownId: input.shutdownId } } as const;
        }
        return { status: 200, body: { mode: "detach-authorized", shutdownId: state.shutdownId } } as const;
      }
      return { status: 200, body: { mode: "disabled", shutdownId: state.shutdownId, detachRequested: !!state.detachRequestedAt } } as const;
    }
    if (input.kind === "detach-ready" || input.kind === "detach-finish") return { status: 409 } as const;
    if (await hasArhReservationHistory(tx, companyId)) {
      return { status: 409, body: { error: ARH_REPLICA_UNSUPPORTED } } as const;
    }
    const expired = state?.leaseUntil != null && state.leaseUntil.getTime() <= Date.now();
    if (input.kind === "probe") {
      return { status: 200, body: { mode: expired || workstation.reserve.phase !== "ONLINE" ? "blocked" : "online" } } as const;
    }
    if (input.kind === "pulse" && (expired || workstation.reserve.phase !== "ONLINE")) {
      return { status: 200, body: { mode: "blocked" } } as const;
    }
    const requestedFormat = input.kind === "sync" ? input.local.format : input.format;
    if (input.kind === "sync" && input.baseline.format !== requestedFormat) return { status: 400 } as const;
    const cloud = await readReplica(tx, companyId, requestedFormat);
    // Only the server supplies the display prefix. No other branch or holding data is copied.
    const metadata = requestedFormat === desktopFormat
      ? await tx.company.findUniqueOrThrow({ where: { id: companyId }, select: { branchPrefix: true } })
      : {};
    if (input.kind === "pulse" && !state && !input.initialized && input.digest !== cloud.digest) {
      return { status: 409, body: { error: "В прежней локальной базе есть расхождения. Она сохранена. Согласуйте данные перед включением синхронизации." } } as const;
    }
    if (input.kind === "shutdown-ack") {
      if (!state?.shutdownId || state.shutdownId !== input.shutdownId ||
          workstation.reserve.phase !== "ONLINE" || pendingReview(state.checkpoint)) {
        return { status: 409, body: { error: "Отключение не подтверждено. Требуется завершить сверку данных." } } as const;
      }
      if (cloud.digest !== input.digest) {
        return { status: 200, body: { mode: "shutdown-refresh", shutdownId: input.shutdownId, snapshot: cloud } } as const;
      }
      await tx.offlineDesktopSync.update({
        where: { companyId }, data: { leaseUntil: null },
      });
      return { status: 200, body: { mode: "disabled", shutdownId: input.shutdownId, detachRequested: !!state.detachRequestedAt } } as const;
    }
    const shutdown = state?.shutdownId ? { shutdownId: state.shutdownId } : {};
    const secret = state?.secret ?? randomBytes(32).toString("hex");
    const proof = (digest: string) => signBaseline(secret, companyId, deviceId, digest);
    if (input.kind === "finish") {
      const checkpoint = z.object({ digest }).safeParse(state?.checkpoint);
      if (!state || state.lastSyncId !== input.id || !checkpoint.success || checkpoint.data.digest !== input.digest) {
        return { status: 409 } as const;
      }
      if (workstation.reserve.phase === "SYNCING") {
        if (cloud.digest !== input.digest) {
          return { status: 409, body: { error: "Базы различаются после загрузки. Запись остаётся закрытой." } } as const;
        }
        await tx.offlineDesktopSync.update({
          where: { companyId }, data: { leaseUntil: new Date(request.at + leaseDuration) },
        });
        await tx.offlineReserve.update({ where: { companyId }, data: { phase: "ONLINE" } });
      }
      return { status: 200, body: { mode: "online", ...shutdown } } as const;
    }

    let snapshot = cloud;
    if (input.kind === "sync") {
      if (!state || (!expired && state.lastSyncId !== input.id && workstation.reserve.phase === "ONLINE")) {
        return { status: 409, body: { error: "Сервер пока принимает записи. Дождитесь перехода в резерв." } } as const;
      }
      if (state.lastSyncId === input.id) {
        if (state.lastSyncDigest !== input.local.digest) return { status: 409 } as const;
      } else {
        if (workstation.reserve.phase === "SYNCING" ||
            (state.leaseUntil != null && request.at < state.leaseUntil.getTime() - 10_000)) {
          return { status: 409 } as const;
        }
        const expected = proof(input.baseline.digest);
        if (input.proof && !timingSafeEqual(Buffer.from(expected), Buffer.from(input.proof))) return { status: 403 } as const;
        if (!input.proof && input.baseline.digest !== input.local.digest) return { status: 403 } as const;
        if (input.baseline.companyId !== companyId || input.local.companyId !== companyId) return { status: 403 } as const;
        let merged = cloud;
        const saved = pendingReview(state.checkpoint);
        if (input.proof) {
          const format = await tx.company.findUniqueOrThrow({
            where: { id: companyId }, select: { branchPrefix: true, documentNumberWidth: true },
          });
          // Bind a decision to the exact authenticated retry. Keep only the previews and
          // decisions in PostgreSQL. The PC resends the original signed batch until finish.
          const options = { format, ordered: !!input.ordered };
          const preview = reconcileReplica(input.baseline, input.local, cloud, options);
          if (preview.issues.length) {
            const revision = hashSyncPayload(JSON.stringify([companyId, deviceId, input.id, input.baseline.digest,
              input.local.digest, cloud.digest, options, preview.issues]));
            if (saved?.revision !== revision || !saved.choices) {
              const review = { revision, issues: preview.issues, onlineUntil: Date.now() + leaseDuration };
              await tx.offlineDesktopSync.update({ where: { companyId }, data: { checkpoint: { review } } });
              return { status: 409, body: {
                conflict: true, error: OFFLINE_CONFLICT_MESSAGE + ".\nКонфликт синхронизации. Откройте сайт и выберите решение. Оставьте программу открытой.",
              } } as const;
            }
            const resolved = reconcileReplica(input.baseline, input.local, cloud, { ...options, choices: saved.choices });
            if (JSON.stringify(resolved.issues) !== JSON.stringify(preview.issues)) {
              throw new UserError("После выбора изменился список конфликтов. Требуется повторная сверка.");
            }
            merged = resolved.snapshot;
          } else merged = preview.snapshot;
        } else if (saved) return { status: 403 } as const;
        await tx.offlineReserve.update({ where: { companyId }, data: { phase: "SYNCING" } });
        snapshot = await applyReplica(tx, cloud, merged, false);
        await tx.offlineDesktopSync.update({
          where: { companyId }, data: {
            lastSyncId: input.id, lastSyncDigest: input.local.digest, checkpoint: { digest: snapshot.digest },
          },
        });
      }
      return { status: 200, body: { mode: "online", ...shutdown, ...metadata, digest: snapshot.digest, proof: proof(snapshot.digest), snapshot } } as const;
    }

    // The request timestamp caps the deadline even if a snapshot takes time to build.
    const leaseUntil = new Date(request.at + leaseDuration);
    const data = { publicKey: request.publicKey, secret, leaseUntil };
    await tx.offlineDesktopSync.upsert({
      where: { companyId }, create: { companyId, deviceId, ...data }, update: data,
    });
    return { status: 200, body: {
      mode: "online", ...shutdown, ...metadata, digest: snapshot.digest, proof: proof(snapshot.digest),
      ...(input.digest === snapshot.digest ? {} : { snapshot }),
    } } as const;
  }, { timeout: 180_000, maxWait: 15_000 });
}

export function syncError(error: unknown) {
  return error instanceof UserError ? error.message : "Синхронизация не завершилась. Данные сохранены, запись на сервере закрыта.";
}
