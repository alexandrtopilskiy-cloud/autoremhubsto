import { prisma } from "@/lib/db";
import { decrypt } from "@/lib/crypto";
import { arhBaseUrl } from "./arh-endpoint";

export async function runArhRevocationCycle(connectionId?: string) {
  const rows = await prisma.arhRevocationOutbox.findMany({
    where: { connectionId, deliveredAt: null, failedAt: null, nextAttemptAt: { lte: new Date() } },
    orderBy: { nextAttemptAt: "asc" }, take: 20,
  });
  for (const row of rows) {
    const attempts = row.attempts + 1;
    const claimed = await prisma.arhRevocationOutbox.updateMany({
      where: { connectionId: row.connectionId, attempts: row.attempts, deliveredAt: null,
        failedAt: null, nextAttemptAt: { lte: new Date() } },
      data: { attempts, nextAttemptAt: new Date(Date.now() + 120000) },
    });
    if (!claimed.count) continue;
    const where = { connectionId: row.connectionId, attempts };
    let error = "transport_error";
    let permanent = false;
    try {
      const connection = await prisma.arhConnection.findUnique({ where: { connectionId: row.connectionId } });
      if (!connection?.revokedAt || !connection.outgoingToken) {
        error = "missing_credentials";
        permanent = true;
      } else {
        const response = await fetch(arhBaseUrl() + "/connections/" + row.connectionId + "/revoke", {
          method: "POST", headers: { Authorization: "Bearer " + decrypt(connection.outgoingToken), Accept: "application/json" },
          redirect: "error", signal: AbortSignal.timeout(15000), cache: "no-store",
        });
        const body = await response.json().catch(() => null);
        if (response.ok && body?.connectionId === row.connectionId && body?.state === "revoked") {
          await prisma.arhRevocationOutbox.updateMany({ where, data: {
            deliveredAt: new Date(), nextAttemptAt: null, lastErrorCode: null,
          } });
          continue;
        }
        error = "http_" + response.status;
        permanent = [400, 401, 403, 404, 422].includes(response.status);
      }
    } catch {
      // Never log credentials or remote response bodies.
    }
    permanent ||= attempts >= 12;
    await prisma.arhRevocationOutbox.updateMany({ where, data: {
      failedAt: permanent ? new Date() : null,
      nextAttemptAt: permanent ? null : new Date(Date.now() + 1000 * (Math.min(3600, 15 * 2 ** Math.min(attempts, 8)) + Math.floor(Math.random() * 16))),
      lastErrorCode: error,
    } });
  }
}
