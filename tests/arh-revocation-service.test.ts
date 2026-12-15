import { describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/db";
import { registerCompany } from "@/lib/services/accounts";
import { authenticateArhToken, confirmArhConnection, generateArhToken, hashArhToken, receiveArhRevocation } from "@/lib/services/arh-connection";

async function fixture(n: number) {
  const { company } = await registerCompany({
    companyName: "STO " + n, name: "Owner", email: "arh" + n + "@example.test", password: "password123",
  });
  const token = generateArhToken();
  const connectionId = randomUUID();
  await prisma.arhConnection.create({ data: {
    companyId: company.id, connectionId, remoteOrganizationId: String(n),
    incomingTokenHash: hashArhToken(token), outgoingToken: "unused-test-value", active: true,
  } });
  await prisma.arhPairingCode.create({ data: {
    companyId: company.id, codeHash: hashArhToken(generateArhToken()), expiresAt: new Date(Date.now() + 600000),
  } });
  return { companyId: company.id, connectionId, token };
}

describe("persistent ARH revocation", () => {
  it("revokes once, invalidates pairing codes and blocks business authentication and confirmation", async () => {
    const a = await fixture(1);
    expect(await authenticateArhToken(a.token)).not.toBeNull();
    expect(await receiveArhRevocation(a.connectionId, a.token)).toEqual({ connectionId: a.connectionId, state: "revoked" });
    const first = await prisma.arhConnection.findUniqueOrThrow({ where: { connectionId: a.connectionId } });
    expect(first.active).toBe(false);
    expect(first.revokedAt).not.toBeNull();
    expect(await prisma.arhPairingCode.count({ where: { companyId: a.companyId, consumedAt: null } })).toBe(0);
    expect(await authenticateArhToken(a.token)).toBeNull();
    expect(await confirmArhConnection(a.connectionId, a.token)).toBe(false);
    await receiveArhRevocation(a.connectionId, a.token);
    const second = await prisma.arhConnection.findUniqueOrThrow({ where: { connectionId: a.connectionId } });
    expect(second.revokedAt).toEqual(first.revokedAt);
    expect(await prisma.arhRevocationOutbox.count()).toBe(0);
  });

  it("does not allow a token to revoke another company's connection", async () => {
    const a = await fixture(1);
    const b = await fixture(2);
    expect(await receiveArhRevocation(b.connectionId, a.token)).toBeNull();
    expect(await authenticateArhToken(b.token)).not.toBeNull();
    await receiveArhRevocation(a.connectionId, a.token);
    expect(await authenticateArhToken(b.token)).not.toBeNull();
    expect(await prisma.arhPairingCode.count({ where: { companyId: b.companyId, consumedAt: null } })).toBe(1);
  });

  it("remains revoked after concurrent confirmation and duplicate revocation", async () => {
    const a = await fixture(1);
    await Promise.all([
      confirmArhConnection(a.connectionId, a.token),
      receiveArhRevocation(a.connectionId, a.token),
      receiveArhRevocation(a.connectionId, a.token),
    ]);
    expect(await authenticateArhToken(a.token)).toBeNull();
    expect(await confirmArhConnection(a.connectionId, a.token)).toBe(false);
  });
});
