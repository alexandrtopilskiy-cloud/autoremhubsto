import { createHash, randomBytes } from "node:crypto";
import { prisma } from "@/lib/db";
import { isLocalRuntime } from "@/lib/local-runtime";

const tokenPattern = /^[A-Za-z0-9_-]{43}$/;

export function hashEquipmentToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

// Call only from an authorized company administrator action.
// The plaintext token is returned once and must never be logged.
export async function rotateEquipmentToken(companyId: string, deviceId: string) {
  if (isLocalRuntime()) throw new Error("Equipment credentials are managed online");
  const token = randomBytes(32).toString("base64url");
  const result = await prisma.equipmentDevice.updateMany({
    where: { id: deviceId, companyId },
    data: { agentTokenHash: hashEquipmentToken(token) },
  });
  if (result.count !== 1) throw new Error("Equipment device not found");
  return token;
}

export async function authenticateEquipmentAgent(request: Request) {
  const reject = (reason: string) => { console.warn("[equipment-auth] rejected:", reason); return null; };
  if (isLocalRuntime()) return reject("local-runtime");
  const header = request.headers.get("authorization") ?? "";
  if (!header.startsWith("Bearer ")) return reject(header ? "invalid-scheme" : "missing-header");
  const token = header.slice(7);
  if (!tokenPattern.test(token)) return reject("invalid-format");
  const hash = hashEquipmentToken(token);
  const device = await prisma.equipmentDevice.findUnique({
    where: { agentTokenHash: hash },
    select: { id: true, companyId: true, enabled: true, kind: true },
  });
  if (!device) return reject("unknown-token");
  if (!device.enabled || device.kind !== "TECHNOVECTOR") return reject("disabled-or-wrong-kind");
  const updated = await prisma.equipmentDevice.updateMany({
    where: { id: device.id, enabled: true, agentTokenHash: hash },
    data: { agentLastSeenAt: new Date() },
  });
  return updated.count === 1 ? { id: device.id, companyId: device.companyId } : reject("credential-changed");
}
