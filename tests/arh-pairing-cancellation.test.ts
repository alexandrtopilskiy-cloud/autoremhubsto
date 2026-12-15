import { describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/db";
import { registerCompany } from "@/lib/services/accounts";
import { requireSession } from "@/lib/auth";
import { generateArhToken, issueArhPairingCode, exchangeArhPairingCode, cancelArhPairing } from "@/lib/services/arh-connection";
vi.mock("@/lib/auth", () => ({ requireSession: vi.fn() }));
vi.mock("@/lib/permissions", () => ({ assertCan: vi.fn() }));

async function fixture() {
  const { company } = await registerCompany({ companyName: "Cancellation STO", name: "Owner", email: "cancel@example.test", password: "password123" });
  vi.mocked(requireSession).mockResolvedValue({ companyId: company.id } as Awaited<ReturnType<typeof requireSession>>);
  const pairing = await issueArhPairingCode();
  return { code: pairing.code, connectionId: randomUUID(), remoteOrganizationId: "1", outgoingToken: generateArhToken() };
}
describe("pairing cancellation", () => {
  it("fences delayed exchange and permits idempotent cancellation", async () => {
    vi.stubEnv("ARH_PAIRING_SECRET", "s".repeat(64));
    try {
      const input = await fixture();
      expect((await cancelArhPairing(input)).state).toBe("cancelled");
      expect((await cancelArhPairing(input)).state).toBe("cancelled");
      await expect(cancelArhPairing({ ...input, remoteOrganizationId: "2" })).rejects.toThrow();
      await expect(exchangeArhPairingCode(input)).rejects.toThrow();
      expect(await prisma.arhConnection.findUnique({ where: { connectionId: input.connectionId } })).toBeNull();
      expect((await exchangeArhPairingCode({ ...input, connectionId: randomUUID() })).companyId).toBeTruthy();
    } finally { vi.unstubAllEnvs(); }
  });
  it("preserves registered connections", async () => {
    vi.stubEnv("ARH_PAIRING_SECRET", "s".repeat(64));
    try {
      const input = await fixture();
      const result = await exchangeArhPairingCode(input);
      expect((await cancelArhPairing(input)).state).toBe("registered");
      await expect(cancelArhPairing({ ...input, remoteOrganizationId: "2" })).rejects.toThrow();
      expect(await exchangeArhPairingCode(input)).toEqual(result);
      expect(await prisma.arhPairingCancellation.findUnique({ where: { connectionId: input.connectionId } })).toBeNull();
    } finally { vi.unstubAllEnvs(); }
  });
  it("serializes concurrent cancellation and exchange", async () => {
    vi.stubEnv("ARH_PAIRING_SECRET", "s".repeat(64));
    try {
      const input = await fixture();
      const [cancel, exchange] = await Promise.allSettled([cancelArhPairing(input), exchangeArhPairingCode(input)]);
      expect(cancel.status).toBe("fulfilled");
      if (cancel.status !== "fulfilled") throw cancel.reason;
      expect(exchange.status).toBe(cancel.value.state === "cancelled" ? "rejected" : "fulfilled");
      const row = await prisma.arhConnection.findUnique({ where: { connectionId: input.connectionId } });
      const fence = await prisma.arhPairingCancellation.findUnique({ where: { connectionId: input.connectionId } });
      expect(Boolean(row)).not.toBe(Boolean(fence));
    } finally { vi.unstubAllEnvs(); }
  });
});
