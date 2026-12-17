import { createHash, randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import type { Role } from "@prisma/client";
import { prisma } from "./db";
import { parsePermissions, PRESETS, viewOnlyPermissions, type Permissions } from "./permissions";
import { isLocalRuntime, localCheckpoint } from "./local-runtime";
import type { DocumentFormat } from "./format";
import { roleLabel } from "./roles";
import { UserError } from "./errors";

export const SESSION_COOKIE = "sto_session";
const SESSION_DAYS = 30;

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 10);
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

function digest(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** Создаёт сессию и возвращает токен для cookie. В базе хранится только его хэш. */
export async function createSession(userId: string, companyId: string, verifiedPasswordHash?: string): Promise<{ token: string; expiresAt: Date }> {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 24 * 3600 * 1000);
  const data = { id: digest(token), userId, companyId, expiresAt };
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended(${companyId}, 61123))`;
    if (verifiedPasswordHash !== undefined) {
      const users = await tx.$queryRaw<{ passwordHash: string }[]>`
        SELECT "passwordHash" FROM "User" WHERE id = ${userId} FOR NO KEY UPDATE
      `;
      if (users[0]?.passwordHash !== verifiedPasswordHash) throw new UserError("Неверный email или пароль");
    }
    const membership = await tx.membership.findFirst({
      where: { userId, companyId, platformBlockedAt: null, company: { platformBlockedAt: null } },
      select: { id: true },
    });
    if (!membership) throw new UserError("Доступ к СТО недоступен");
    await tx.session.create({ data });
  });
  return { token, expiresAt };
}

// Shared by session resolution and sensitive platform-only operations.
export function isPlatformAdminAccount(account: { platformAdmin: boolean; email: string }) {
  return !isLocalRuntime() && account.platformAdmin && account.email === "top87_87@mail.ru";
}

export type SessionCtx = {
  userId: string;
  userName: string;
  companyId: string;
  companyName: string;
  branchPrefix: string | null;
  documentFormat: DocumentFormat;
  isHoldingOwner: boolean;
  role: Role;
  /** Название роли для шапки: своя роль СТО или встроенная. */
  roleName: string;
  perms: Permissions;
  cloudReadOnly: boolean;
  isOfflineMaster: boolean;
  isPlatformAdmin: boolean;
};

export async function resolveSession(token: string | undefined): Promise<SessionCtx | null> {
  if (!token) return null;
  const s = await prisma.session.findUnique({
    where: { id: digest(token) },
    include: { user: true },
  });
  if (!s) return null;
  if (s.expiresAt < new Date()) {
    await prisma.session.delete({ where: { id: s.id } }).catch(() => {});
    return null;
  }
  // Доступ к компании мог быть отозван после входа.
  const m = await prisma.membership.findUnique({
    where: { userId_companyId: { userId: s.userId, companyId: s.companyId } },
    include: { company: { include: { holding: { select: { ownerId: true } }, offlineReserve: { select: { phase: true, masterMembershipId: true } }, desktopSync: { select: { leaseUntil: true, localMode: true } } } }, customRole: true },
  });
  if (!m || m.platformBlockedAt || m.company.platformBlockedAt) return null;
  const custom = m.role !== "OWNER" ? m.customRole : null;
  const phase = m.company.offlineReserve?.phase;
  const sync = m.company.desktopSync;
  const local = isLocalRuntime();
  const checkpoint = local ? await localCheckpoint(prisma, m.companyId) : undefined;
  const cloudReadOnly = local ? sync?.localMode !== "EDIT" || checkpoint?.format !== "2" :
    (!!phase && phase !== "ONLINE") || (sync?.leaseUntil != null && sync.leaseUntil.getTime() <= Date.now());
  const branchPrefix = local ? checkpoint?.prefix ?? null : m.company.branchPrefix;
  const basePerms = custom ? parsePermissions(custom.permissions) : PRESETS[m.role];
  const perms = local ? { ...basePerms, sections: { ...basePerms.sections, settings: "VIEW" as const } } : basePerms;
  return {
    userId: s.userId,
    userName: s.user.name?.trim() || s.user.email,
    companyId: s.companyId,
    companyName: m.company.name,
    branchPrefix,
    documentFormat: { branchPrefix, documentNumberWidth: m.company.documentNumberWidth },
    isHoldingOwner: !local && m.role === "OWNER" && m.company.holding?.ownerId === s.userId,
    role: m.role,
    roleName: custom?.name ?? roleLabel(m.role),
    perms: cloudReadOnly ? viewOnlyPermissions(perms) : perms,
    cloudReadOnly,
    isPlatformAdmin: isPlatformAdminAccount(s.user),
    isOfflineMaster: m.id === m.company.offlineReserve?.masterMembershipId,
  };
}

export async function destroySession(token: string | undefined): Promise<void> {
  if (!token) return;
  await prisma.session.deleteMany({ where: { id: digest(token) } });
}
