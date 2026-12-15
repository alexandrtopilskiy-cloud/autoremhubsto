import { describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/db";
import { registerCompany } from "@/lib/services/accounts";
import { requireSession } from "@/lib/auth";
import { assertCan } from "@/lib/permissions";
import { generateArhToken, hashArhToken, getArhConnectionStatus, issueArhPairingCode, revokeArhConnectionLocally } from "@/lib/services/arh-connection";

vi.mock("@/lib/auth", () => ({ requireSession: vi.fn() }));
vi.mock("@/lib/permissions", () => ({ assertCan: vi.fn() }));

async function fixture(suffix: string, remoteOrganizationId: string) {
  const { company } = await registerCompany({
    companyName: "STO " + suffix, name: "Owner", email: suffix + "@example.test", password: "password123",
  });
  const connection = await prisma.arhConnection.create({ data: {
    companyId: company.id, connectionId: randomUUID(), remoteOrganizationId,
    incomingTokenHash: hashArhToken(generateArhToken()), outgoingToken: "unused-test-value", active: true,
  } });
  return { company, connection };
}
function session(companyId: string) {
  vi.mocked(requireSession).mockResolvedValue({ companyId } as Awaited<ReturnType<typeof requireSession>>);
}

describe("ARH settings access", () => {
  it("rejects all settings services when permission is denied", async () => {
    const a = await fixture("denied", "1");
    session(a.company.id);
    vi.mocked(assertCan).mockImplementation(() => { throw new Error("Forbidden"); });
    try {
      await expect(getArhConnectionStatus()).rejects.toThrow("Forbidden");
      await expect(issueArhPairingCode()).rejects.toThrow("Forbidden");
      await expect(revokeArhConnectionLocally()).rejects.toThrow("Forbidden");
      expect(await prisma.arhPairingCode.count()).toBe(0);
      expect(await prisma.arhRevocationOutbox.count()).toBe(0);
      expect((await prisma.arhConnection.findUniqueOrThrow({ where: { id: a.connection.id } })).active).toBe(true);
    } finally { vi.mocked(assertCan).mockReset(); }
  });

  it("isolates status and revocation by session company", async () => {
    const a = await fixture("first", "1");
    const b = await fixture("second", "2");
    session(a.company.id);
    expect(await getArhConnectionStatus()).toMatchObject({ connectionId: a.connection.connectionId, state: "active" });
    await revokeArhConnectionLocally();
    expect(await getArhConnectionStatus()).toMatchObject({ state: "revoked", revocationSync: "pending" });
    session(b.company.id);
    expect(await getArhConnectionStatus()).toMatchObject({ connectionId: b.connection.connectionId, state: "active" });
    expect(await prisma.arhRevocationOutbox.findUnique({ where: { connectionId: b.connection.connectionId } })).toBeNull();
  });
});
