import { createHash, randomBytes } from "node:crypto";
import { prisma } from "@/lib/db";
import { requireSession } from "@/lib/auth";
import { assertCan } from "@/lib/permissions";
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
    const company = await tx.company.findUnique({
      where: { id: session.companyId },
      select: { platformBlockedAt: true },
    });
    if (!company || company.platformBlockedAt) {
      throw new UserError("Подключение компании недоступно");
    }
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
