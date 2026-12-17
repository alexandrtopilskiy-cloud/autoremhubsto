import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { isPlatformAdminAccount, verifyPassword } from "../auth-core";
import { prisma } from "../db";
import { UserError } from "../errors";
import { isLocalRuntime } from "../local-runtime";
import { lockReserve } from "./offline-reserve";

type Reader = Pick<Prisma.TransactionClient, "company">;

// Load the reserve and credential identity in one query. Do not return signing
// material, codes, checkpoint rows or secrets to the page/client.
function loadState(db: Reader, companyId: string) {
  return db.company.findUnique({
    where: { id: companyId },
    select: {
      id: true, platformBlockedAt: true,
      offlineReserve: { select: {
        phase: true, masterMembershipId: true,
        workstation: { select: {
          name: true, pairedAt: true, publicKey: true, pairingHash: true,
          pairingExpiresAt: true, replicaCodeHash: true, replicaCodeExpiry: true,
        } },
      } },
      desktopSync: { select: {
        deviceId: true, publicKey: true, leaseUntil: true, localMode: true,
        shutdownId: true, shutdownRequestedAt: true, detachRequestedAt: true,
        lastSyncId: true, lastSyncDigest: true, checkpoint: true,
      } },
    },
  });
}

type State = NonNullable<Awaited<ReturnType<typeof loadState>>>;

function resetToken(state: State) {
  // Optimistic concurrency check, NOT an authorization token. A replacement
  // pairing, fresh pulse, reconciliation or shutdown must invalidate the form.
  return createHash("sha256").update(JSON.stringify(state)).digest("hex");
}

function needsReset(state: State) {
  return !!state.desktopSync || (state.offlineReserve != null && state.offlineReserve.phase !== "ONLINE");
}

export async function getPlatformOfflineReset(companyId: string) {
  if (isLocalRuntime()) return null;
  const state = await loadState(prisma, companyId);
  if (!state) return null;
  const sync = state.desktopSync;
  const lastReset = await prisma.offlineEmergencyReset.findFirst({
    where: { companyId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { createdAt: true, reason: true, actorUserId: true, previousPhase: true, workstationName: true },
  });
  return {
    available: needsReset(state) && sync?.localMode == null,
    token: resetToken(state),
    phase: state.offlineReserve?.phase ?? "ONLINE",
    workstationName: state.offlineReserve?.workstation?.name ?? null,
    deviceId: sync?.deviceId ?? null,
    leaseUntil: sync?.leaseUntil ?? null,
    shutdownPending: !!sync?.shutdownId,
    detachPending: !!sync?.detachRequestedAt,
    hasCheckpoint: sync?.checkpoint != null,
    lastReset,
  };
}

const inputSchema = z.object({
  token: z.string().regex(/^[a-f0-9]{64}$/, "Обновите карточку СТО"),
  reason: z.string().trim().min(3, "Укажите причину сброса").max(500),
  confirmation: z.literal("СБРОС", { error: "Введите слово СБРОС точно как указано" }),
  stopped: z.literal("yes", { error: "Подтвердите остановку ПК и отказ от локальных изменений" }),
  administratorPassword: z.string().min(1, "Введите пароль администратора"),
}).strict();

/**
 * Extraordinary recovery only. The server's current business data wins.
 * No merge, replay, fake shutdown receipt or CRUD on business tables.
 * A disconnected PC cannot be fenced remotely; its operator must stop it
 * and retire its old local data before submitting this form.
 */
export async function emergencyResetOfflineReserve(companyId: string, actorUserId: string, input: unknown) {
  if (isLocalRuntime()) throw new UserError("Аварийный сброс доступен только на сервере");
  const values = inputSchema.parse(input);
  return prisma.$transaction(async tx => {
    await lockReserve(tx, companyId);
    const actor = await tx.user.findUnique({
      where: { id: actorUserId }, select: { email: true, platformAdmin: true, passwordHash: true },
    });
    if (!actor || !isPlatformAdminAccount(actor)) throw new UserError("Аварийный сброс доступен только администратору платформы");
    if (!await verifyPassword(values.administratorPassword, actor.passwordHash)) {
      throw new UserError("Ваш текущий пароль введён неверно");
    }

    const state = await loadState(tx, companyId);
    if (!state) throw new UserError("СТО не найдена");
    if (!needsReset(state) || resetToken(state) !== values.token) {
      throw new UserError("Состояние резерва изменилось. Обновите карточку СТО");
    }
    const sync = state.desktopSync;
    if (sync?.localMode != null) throw new UserError("Обнаружено локальное состояние. Аварийный сброс остановлен");
    // Prevent immediate cloud writes while a still-valid local lease may exist.
    // The operator must explicitly stop the old PC first; expiry alone never
    // proves that an offline PC is stopped.
    if (sync?.leaseUntil && sync.leaseUntil.getTime() > Date.now()) {
      throw new UserError("Разрешение резервного ПК ещё действует. Остановите ПК, дождитесь истечения срока и обновите карточку");
    }

    const keys = [...new Set([state.offlineReserve?.workstation?.publicKey, sync?.publicKey]
      .filter((key): key is string => !!key))];
    for (const publicKey of keys) {
      // Null identity means irrevocable rejection, NOT signed acknowledgement
      // or authorization to remove a local database.
      await tx.offlineRetiredKey.upsert({
        where: { companyId_publicKey: { companyId, publicKey } },
        create: { companyId, publicKey },
        update: { deviceId: null, shutdownId: null },
      });
    }
    // Same tenant-specific, transaction-scoped administrative bypass used by
    // other platform operations. Never change platformBlockedAt or master.
    await tx.$queryRaw`SELECT set_config('sto.platform_company', ${companyId}, true)`;
    await tx.offlineEmergencyReset.create({
      data: {
        companyId, actorUserId, reason: values.reason,
        previousPhase: state.offlineReserve?.phase ?? "ONLINE",
        previousLeaseUntil: sync?.leaseUntil ?? null,
        previousShutdownId: sync?.shutdownId ?? null,
        previousSyncId: sync?.lastSyncId ?? null,
        hadCheckpoint: sync?.checkpoint != null,
        deviceId: sync?.deviceId ?? null,
        workstationName: state.offlineReserve?.workstation?.name ?? null,
        retiredKeyCount: keys.length,
      },
    });
    await tx.offlineDesktopSync.deleteMany({ where: { companyId } });
    await tx.offlineWorkstation.deleteMany({ where: { companyId } });
    await tx.offlineReserve.updateMany({
      where: { companyId }, data: { phase: "ONLINE" },
    });
  });
}
