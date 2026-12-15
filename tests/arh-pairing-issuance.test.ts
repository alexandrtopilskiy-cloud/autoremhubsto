import { describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/db";
import { registerCompany } from "@/lib/services/accounts";
import { requireSession } from "@/lib/auth";
import { generateArhToken, hashArhToken, issueArhPairingCode } from "@/lib/services/arh-connection";

vi.mock("@/lib/auth", () => ({ requireSession: vi.fn() }));
vi.mock("@/lib/permissions", () => ({ assertCan: vi.fn() }));

async function fixture() {
  const { company } = await registerCompany({
    companyName: "Pairing STO", name: "Owner", email: "pairing@example.test", password: "password123",
  });
  vi.mocked(requireSession).mockResolvedValue({ companyId: company.id } as Awaited<ReturnType<typeof requireSession>>);
  return company;
}

describe("ARH pairing issuance", () => {
  it("invalidates previous unused codes", async () => {
    const company = await fixture();
    const first = await issueArhPairingCode();
    const second = await issueArhPairingCode();
    expect(first.code).not.toBe(second.code);
    expect((await prisma.arhPairingCode.findUniqueOrThrow({ where: { codeHash: hashArhToken(first.code) } })).consumedAt).not.toBeNull();
    expect(await prisma.arhPairingCode.count({ where: { companyId: company.id, consumedAt: null } })).toBe(1);
  });

  it("rejects new codes for an existing revoked connection", async () => {
    const company = await fixture();
    await prisma.arhConnection.create({ data: {
      companyId: company.id, connectionId: randomUUID(), remoteOrganizationId: "1",
      incomingTokenHash: hashArhToken(generateArhToken()), outgoingToken: "unused-test-value",
      active: false, revokedAt: new Date(),
    } });
    await expect(issueArhPairingCode()).rejects.toThrow();
    expect(await prisma.arhPairingCode.count({ where: { companyId: company.id } })).toBe(0);
  });
});
