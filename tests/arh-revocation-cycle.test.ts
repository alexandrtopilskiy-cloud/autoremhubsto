import { afterEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/db";
import { registerCompany } from "@/lib/services/accounts";
import { encrypt } from "@/lib/crypto";
import { generateArhToken, hashArhToken } from "@/lib/services/arh-connection";
import { runArhRevocationCycle } from "@/lib/services/arh-revocation-cycle";

afterEach(() => vi.unstubAllGlobals());

async function fixture() {
  const { company } = await registerCompany({
    companyName: "Test STO", name: "Owner", email: "outbox@example.test", password: "password123",
  });
  const connectionId = randomUUID();
  await prisma.arhConnection.create({ data: {
    companyId: company.id, connectionId, remoteOrganizationId: "1",
    incomingTokenHash: hashArhToken(generateArhToken()),
    outgoingToken: encrypt(generateArhToken()), active: false, revokedAt: new Date(),
  } });
  await prisma.arhRevocationOutbox.create({ data: { connectionId, nextAttemptAt: new Date() } });
  return connectionId;
}

describe("revocation delivery", () => {
  it("retries transport failures and mismatched acknowledgements", async () => {
    const connectionId = await fixture();
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(new Error("timeout"))
      .mockResolvedValueOnce(Response.json({ connectionId: randomUUID(), state: "revoked" }))
      .mockResolvedValueOnce(Response.json({ connectionId, state: "revoked" }));
    vi.stubGlobal("fetch", fetchMock);
    for (let attempt = 1; attempt <= 3; attempt++) {
      await prisma.arhRevocationOutbox.update({ where: { connectionId }, data: { nextAttemptAt: new Date() } });
      await runArhRevocationCycle();
      const row = await prisma.arhRevocationOutbox.findUniqueOrThrow({ where: { connectionId } });
      expect(row.attempts).toBe(attempt);
      if (attempt < 3) expect(row.deliveredAt).toBeNull();
      else expect(row.deliveredAt).not.toBeNull();
    }
    await runArhRevocationCycle();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("records permanent authorization failure without retrying", async () => {
    const connectionId = await fixture();
    const fetchMock = vi.fn().mockResolvedValue(Response.json({}, { status: 401 }));
    vi.stubGlobal("fetch", fetchMock);
    await runArhRevocationCycle();
    const row = await prisma.arhRevocationOutbox.findUniqueOrThrow({ where: { connectionId } });
    expect(row.failedAt).not.toBeNull();
    expect(row.deliveredAt).toBeNull();
    expect(row.nextAttemptAt).toBeNull();
    await runArhRevocationCycle();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
