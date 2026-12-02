import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { prisma } from "../db";
import { UserError } from "../errors";

export const LOGIN_SELECTION_COOKIE = "sto_workshop_selection";
export const LOGIN_SELECTION_SECONDS = 300;

function signature(payload: string, passwordHash: string) {
  return createHmac("sha256", passwordHash).update("sto-workshop-login/v1:").update(payload).digest();
}

export function issueLoginSelection(userId: string, passwordHash: string) {
  const expiry = Date.now() + LOGIN_SELECTION_SECONDS * 1000;
  const payload = `${userId}.${expiry}.${randomBytes(16).toString("base64url")}`;
  return `${payload}.${signature(payload, passwordHash).toString("base64url")}`;
}

export async function verifyLoginSelection(token: string | undefined) {
  const match = token?.match(/^([A-Za-z0-9_-]{1,64})\.(\d{13})\.([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/);
  const invalid = () => new UserError("Время выбора СТО истекло. Войдите заново.");
  if (!match) throw invalid();
  const [, userId, expiry, nonce, proof] = match;
  const now = Date.now();
  if (Number(expiry) <= now || Number(expiry) > now + LOGIN_SELECTION_SECONDS * 1000) throw invalid();
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { passwordHash: true } });
  if (!user || !timingSafeEqual(signature(`${userId}.${expiry}.${nonce}`, user.passwordHash), Buffer.from(proof, "base64url"))) {
    throw invalid();
  }
  return { userId, verifiedPasswordHash: user.passwordHash };
}
