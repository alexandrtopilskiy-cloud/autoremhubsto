import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/integrations/v1/connections/[connectionId]/revoke/route";
import { receiveArhRevocation } from "@/lib/services/arh-connection";

vi.mock("@/lib/services/arh-connection", () => ({ receiveArhRevocation: vi.fn() }));

const id = "12345678-1234-4234-8234-123456789abc";
const token = "a".repeat(43);
const context = { params: Promise.resolve({ connectionId: id }) };
const request = (authorization?: string) => new Request("https://example.test/revoke", {
  method: "POST", headers: authorization ? { authorization } : {},
});

describe("ARH revocation HTTP boundary", () => {
  beforeEach(() => vi.resetAllMocks());

  it("acknowledges the matching connection", async () => {
    vi.mocked(receiveArhRevocation).mockResolvedValue({ connectionId: id, state: "revoked" });
    const response = await POST(request("Bearer " + token), context);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ connectionId: id, state: "revoked" });
    expect(receiveArhRevocation).toHaveBeenCalledWith(id, token);
  });

  it("rejects missing credentials without calling the service", async () => {
    expect((await POST(request(), context)).status).toBe(401);
    expect(receiveArhRevocation).not.toHaveBeenCalled();
  });

  it("rejects unmatched credentials", async () => {
    vi.mocked(receiveArhRevocation).mockResolvedValue(null);
    expect((await POST(request("Bearer " + token), context)).status).toBe(401);
  });
});
