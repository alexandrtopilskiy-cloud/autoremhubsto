import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { requireSession } from "@/lib/auth";
import { assertCan } from "@/lib/permissions";
import { encrypt, decrypt } from "@/lib/crypto";
import { UserError } from "@/lib/errors";

const PAIRING_TTL_MS = 10 * 60 * 1000;

export function hashArhToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function generateArhToken(): string {
  return randomBytes(32).toString("base64url");
}

// Called only from an authenticated settings action. Never log the returned code.
export async function issueArhPairingCode() {
  const session = await requireSession();
  assertCan(session.perms, "settings", "FULL");
  const code = generateArhToken();
  const expiresAt = new Date(Date.now() + PAIRING_TTL_MS);

  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Company" WHERE id = ${session.companyId} FOR UPDATE`;
    const company = await tx.company.findUnique({
      where: { id: session.companyId },
      select: { platformBlockedAt: true },
    });
    if (!company || company.platformBlockedAt) {
      throw new UserError("Подключение компании недоступно");
    }
    const existing = await tx.arhConnection.findUnique({ where: { companyId: session.companyId }, select: { id: true } });
    if (existing) throw new UserError("Связь с ARH уже существует; повторное подключение недоступно");
    await tx.arhPairingCode.updateMany({
      where: { companyId: session.companyId, consumedAt: null }, data: { consumedAt: new Date() },
    });
    await tx.arhPairingCode.create({
      data: { companyId: session.companyId, codeHash: hashArhToken(code), expiresAt },
    });
  });
  return { code, expiresAt: expiresAt.toISOString() };
}

// Returns only the authorization context, never stored credentials.
export async function authenticateArhToken(token: string) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const connection = await prisma.arhConnection.findUnique({
    where: { incomingTokenHash: hashArhToken(token) },
    select: {
      id: true, companyId: true, connectionId: true, active: true,
      revokedAt: true, company: { select: { platformBlockedAt: true } },
    },
  });
  if (!connection?.active || connection.revokedAt || connection.company.platformBlockedAt) return null;
  return { id: connection.id, companyId: connection.companyId, connectionId: connection.connectionId };
}

/** Internal exchange service. The HTTP boundary must authenticate the ARH server. */
export async function exchangeArhPairingCode(input: {
  code: string;
  connectionId: string;
  remoteOrganizationId: string;
  outgoingToken: string;
}) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(input.code) ||
      !/^[A-Za-z0-9_-]{43}$/.test(input.outgoingToken) ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.connectionId) ||
      !/^[1-9][0-9]{0,18}$/.test(input.remoteOrganizationId)) {
    throw new UserError("Некорректные параметры подключения");
  }
  const secret = process.env.ARH_PAIRING_SECRET;
  if (!secret || secret.length < 43) throw new Error("ARH pairing is not configured");
  const incomingToken = createHmac("sha256", secret)
    .update(JSON.stringify(["arh-pairing-v1", input.code, input.connectionId, input.remoteOrganizationId, input.outgoingToken]))
    .digest("base64url");
  const outgoingToken = encrypt(input.outgoingToken);
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${input.connectionId.toLowerCase()}::text, 0))`;
    if (await tx.arhPairingCancellation.findUnique({ where: { connectionId: input.connectionId } })) {
      throw new UserError("Попытка подключения отменена");
    }
    const now = new Date();
    const pairing = await tx.arhPairingCode.findUnique({
      where: { codeHash: hashArhToken(input.code) },
      include: { company: { select: { platformBlockedAt: true } } },
    });
    if (!pairing) throw new UserError("Код подключения недействителен");
    await tx.$queryRaw`SELECT id FROM "Company" WHERE id = ${pairing.companyId} FOR UPDATE`;
    const currentPairing = await tx.arhPairingCode.findUnique({
      where: { id: pairing.id },
      include: { company: { select: { platformBlockedAt: true } } },
    });
    if (!currentPairing || currentPairing.company.platformBlockedAt) {
      throw new UserError("Код подключения недействителен");
    }
    if (currentPairing.consumedAt) {
      const existing = await tx.arhConnection.findUnique({ where: { connectionId: input.connectionId } });
      if (!existing || existing.companyId !== pairing.companyId ||
          existing.remoteOrganizationId !== input.remoteOrganizationId || existing.revokedAt ||
          existing.incomingTokenHash !== hashArhToken(incomingToken) ||
          decrypt(existing.outgoingToken) !== input.outgoingToken) {
        throw new UserError("Код подключения недействителен");
      }
      return { connectionId: existing.connectionId, companyId: existing.companyId, incomingToken };
    }
    // Expired codes cannot create a connection; only an exact authenticated replay above can recover one.
    if (currentPairing.expiresAt <= new Date()) throw new UserError("Код подключения недействителен");
    const claimed = await tx.arhPairingCode.updateMany({
      where: { id: pairing.id, consumedAt: null, expiresAt: { gt: now } },
      data: { consumedAt: now },
    });
    if (claimed.count !== 1) throw new UserError("Код подключения недействителен");
    await tx.arhConnection.create({
      data: {
        companyId: pairing.companyId,
        connectionId: input.connectionId,
        remoteOrganizationId: input.remoteOrganizationId,
        incomingTokenHash: hashArhToken(incomingToken),
        outgoingToken,
        active: false,
      },
    });
    return { connectionId: input.connectionId, companyId: pairing.companyId, incomingToken };
  });
}

export async function confirmArhConnection(connectionId: string, token: string) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return false;
  const result = await prisma.arhConnection.updateMany({
    where: { connectionId, incomingTokenHash: hashArhToken(token), revokedAt: null,
      company: { platformBlockedAt: null } },
    data: { active: true },
  });
  return result.count === 1;
}

export async function getArhConnectionStatus() {
  const session = await requireSession();
  assertCan(session.perms, "settings", "FULL");
  const row = await prisma.arhConnection.findUnique({
    where: { companyId: session.companyId },
    select: { connectionId: true, active: true, revokedAt: true },
  });
  const event = row?.revokedAt ? await prisma.arhRevocationOutbox.findUnique({
    where: { connectionId: row.connectionId }, select: { deliveredAt: true, failedAt: true },
  }) : null;
  const revocationSync = row?.revokedAt ? (!event ? "unknown" : event.deliveredAt ? "delivered" : event.failedAt ? "failed" : "pending") : null;
  return row ? { ...row, revocationSync, state: row.revokedAt ? "revoked" : row.active ? "active" : "pending" }
    : { active: false, state: "unconnected", revocationSync };
}

// Internal: caller holds the transaction lock on Company and has authorized the operation.
export async function queueArhRevocation(tx: Prisma.TransactionClient, companyId: string, retryFailed = false) {
  const now = new Date();
  const connection = await tx.arhConnection.findUnique({
    where: { companyId }, select: { connectionId: true },
  });
  if (connection) {
    const changed = await tx.arhConnection.updateMany({
      where: { companyId, connectionId: connection.connectionId, revokedAt: null },
      data: { active: false, revokedAt: now },
    });
    if (changed.count === 1) {
      await tx.arhRevocationOutbox.upsert({
        where: { connectionId: connection.connectionId },
        create: { connectionId: connection.connectionId, nextAttemptAt: now },
        update: {},
      });
    }
    if (retryFailed) {
      await tx.arhRevocationOutbox.updateMany({
        where: { connectionId: connection.connectionId, failedAt: { not: null }, deliveredAt: null },
        data: { failedAt: null, attempts: 0, nextAttemptAt: now, lastErrorCode: null },
      });
    }
  }
  await tx.arhPairingCode.updateMany({
    where: { companyId, consumedAt: null }, data: { consumedAt: now },
  });
  return connection?.connectionId;
}

export async function revokeArhConnectionLocally() {
  const session = await requireSession();
  assertCan(session.perms, "settings", "FULL");
  await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "Company" WHERE id = ${session.companyId} FOR UPDATE`;
    await queueArhRevocation(tx, session.companyId);
  });
}

/** Revocation-only authentication; never use this for business API access. */
export async function receiveArhRevocation(connectionId: string, token: string) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token) ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(connectionId)) return null;

  return prisma.$transaction(async tx => {
    const row = await tx.arhConnection.findUnique({
      where: { connectionId },
      select: { id: true, companyId: true, incomingTokenHash: true },
    });
    const tokenHash = hashArhToken(token);
    if (!row || !timingSafeEqual(Buffer.from(row.incomingTokenHash, "hex"), Buffer.from(tokenHash, "hex"))) return null;
    await tx.$queryRaw`SELECT id FROM "Company" WHERE id = ${row.companyId} FOR UPDATE`;
    const now = new Date();
    await tx.arhConnection.updateMany({
      where: { id: row.id, connectionId, incomingTokenHash: tokenHash, revokedAt: null },
      data: { active: false, revokedAt: now },
    });
    await tx.arhPairingCode.updateMany({
      where: { companyId: row.companyId, consumedAt: null },
      data: { consumedAt: now },
    });
    return { connectionId, state: "revoked" as const };
  });
}

/** Recovery proof is the original ARH-generated directional token, not a business credential. */
export async function recoverArhRevocation(connectionId: string, proof: string) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(proof) ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(connectionId)) return null;
  return prisma.$transaction(async tx => {
    const row = await tx.arhConnection.findUnique({ where: { connectionId } });
    if (!row) return null;
    const expected = Buffer.from(hashArhToken(decrypt(row.outgoingToken)), "hex");
    const actual = Buffer.from(hashArhToken(proof), "hex");
    if (!timingSafeEqual(expected, actual)) return null;
    await tx.$queryRaw`SELECT id FROM "Company" WHERE id = ${row.companyId} FOR UPDATE`;
    const now = new Date();
    await tx.arhConnection.updateMany({
      where: { id: row.id, revokedAt: null }, data: { active: false, revokedAt: now },
    });
    await tx.arhPairingCode.updateMany({
      where: { companyId: row.companyId, consumedAt: null }, data: { consumedAt: now },
    });
    return { connectionId, state: "revoked" as const };
  });
}

export async function cancelArhPairing(input: { connectionId: string; remoteOrganizationId: string }) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.connectionId) ||
      !/^[1-9][0-9]{0,18}$/.test(input.remoteOrganizationId)) throw new UserError("Некорректные параметры отмены");
  const connectionId = input.connectionId.toLowerCase();
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${connectionId}::text, 0))`;
    const registered = await tx.arhConnection.findUnique({ where: { connectionId } });
    if (registered) {
      if (registered.remoteOrganizationId !== input.remoteOrganizationId) throw new UserError("Несовпадение организации");
      return { connectionId, remoteOrganizationId: input.remoteOrganizationId, state: "registered" as const };
    }
    const existing = await tx.arhPairingCancellation.findUnique({ where: { connectionId } });
    if (existing && existing.remoteOrganizationId !== input.remoteOrganizationId) throw new UserError("Несовпадение организации");
    if (!existing) await tx.arhPairingCancellation.create({ data: { connectionId, remoteOrganizationId: input.remoteOrganizationId } });
    return { connectionId, remoteOrganizationId: input.remoteOrganizationId, state: "cancelled" as const };
  });
}
