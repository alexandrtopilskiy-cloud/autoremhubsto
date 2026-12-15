import { describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/db";
import { registerCompany } from "@/lib/services/accounts";
import { requireSession } from "@/lib/auth";
import { generateArhToken, hashArhToken, revokeArhConnectionLocally } from "@/lib/services/arh-connection";

vi.mock("@/lib/auth", () => ({ requireSession: vi.fn() }));
vi.mock("@/lib/permissions", () => ({ assertCan: vi.fn() }));

describe("local revocation outbox", () => {
  it("persists one event and preserves the first revocation timestamp", async () => {
    const { company } = await registerCompany({
      companyName: "Test STO", name: "Owner", email: "local-revoke@example.test", password: "password123",
    });
    vi.mocked(requireSession).mockResolvedValue({ companyId: company.id } as Awaited<ReturnType<typeof requireSession>>);
    const connectionId = randomUUID();
    await prisma.arhConnection.create({ data: {
      companyId: company.id, connectionId, remoteOrganizationId: "1",
      incomingTokenHash: hashArhToken(generateArhToken()), outgoingToken: "unused-test-value", active: true,
    } });
    await revokeArhConnectionLocally();
    const first = await prisma.arhConnection.findUniqueOrThrow({ where: { connectionId } });
    expect(first.active).toBe(false);
    expect(first.revokedAt).not.toBeNull();
    const event = await prisma.arhRevocationOutbox.findUniqueOrThrow({ where: { connectionId } });
    expect(event.attempts).toBe(0);
    expect(event.deliveredAt).toBeNull();
    await revokeArhConnectionLocally();
    expect(await prisma.arhRevocationOutbox.count()).toBe(1);
    expect((await prisma.arhConnection.findUniqueOrThrow({ where: { connectionId } })).revokedAt).toEqual(first.revokedAt);
  });
});
