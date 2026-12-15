import { describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/db";
import { registerCompany } from "@/lib/services/accounts";
import { requireSession } from "@/lib/auth";
import { generateArhToken, hashArhToken, issueArhPairingCode, exchangeArhPairingCode } from "@/lib/services/arh-connection";

vi.mock("@/lib/auth", () => ({ requireSession: vi.fn() }));
vi.mock("@/lib/permissions", () => ({ assertCan: vi.fn() }));

describe("expired pairing recovery", () => {
  it("allows exact committed replay but rejects new or altered exchanges", async () => {
    const { company } = await registerCompany({ companyName: "Replay STO", name: "Owner", email: "expired-replay@example.test", password: "password123" });
    vi.mocked(requireSession).mockResolvedValue({ companyId: company.id } as Awaited<ReturnType<typeof requireSession>>);
    vi.stubEnv("ARH_PAIRING_SECRET", "s".repeat(64));
    try {
      const unused = await issueArhPairingCode();
      await prisma.arhPairingCode.update({ where: { codeHash: hashArhToken(unused.code) }, data: { expiresAt: new Date(0) } });
      const input = { code: unused.code, connectionId: randomUUID(), remoteOrganizationId: "1", outgoingToken: generateArhToken() };
      await expect(exchangeArhPairingCode(input)).rejects.toThrow();
      const pairing = await issueArhPairingCode();
      input.code = pairing.code;
      const first = await exchangeArhPairingCode(input);
      await prisma.arhPairingCode.update({ where: { codeHash: hashArhToken(pairing.code) }, data: { expiresAt: new Date(0) } });
      expect(await exchangeArhPairingCode(input)).toEqual(first);
      await expect(exchangeArhPairingCode({ ...input, outgoingToken: generateArhToken() })).rejects.toThrow();
      await expect(exchangeArhPairingCode({ ...input, connectionId: randomUUID() })).rejects.toThrow();
      await prisma.arhConnection.update({ where: { connectionId: input.connectionId }, data: { revokedAt: new Date(), active: false } });
      await expect(exchangeArhPairingCode(input)).rejects.toThrow();
      expect(await prisma.arhConnection.count()).toBe(1);
    } finally { vi.unstubAllEnvs(); }
  });
});
