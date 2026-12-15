import { describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/db";
import { encrypt } from "@/lib/crypto";
import { registerCompany } from "@/lib/services/accounts";
import { generateArhToken, hashArhToken, recoverArhRevocation, confirmArhConnection } from "@/lib/services/arh-connection";

describe("lost exchange response recovery", () => {
  it("requires original pairing proof and prevents subsequent confirmation", async () => {
    const { company } = await registerCompany({
      companyName: "Recovery STO", name: "Owner", email: "recovery@example.test", password: "password123",
    });
    const connectionId = randomUUID();
    const proof = generateArhToken();
    const incoming = generateArhToken();
    await prisma.arhConnection.create({ data: {
      companyId: company.id, connectionId, remoteOrganizationId: "1",
      incomingTokenHash: hashArhToken(incoming), outgoingToken: encrypt(proof), active: false,
    } });
    expect(await recoverArhRevocation(connectionId, incoming)).toBeNull();
    expect(await recoverArhRevocation(randomUUID(), proof)).toBeNull();
    expect(await recoverArhRevocation(connectionId, proof)).toEqual({ connectionId, state: "revoked" });
    const first = await prisma.arhConnection.findUniqueOrThrow({ where: { connectionId } });
    expect(first.revokedAt).not.toBeNull();
    expect(await confirmArhConnection(connectionId, incoming)).toBe(false);
    await recoverArhRevocation(connectionId, proof);
    expect((await prisma.arhConnection.findUniqueOrThrow({ where: { connectionId } })).revokedAt).toEqual(first.revokedAt);
  });
});
