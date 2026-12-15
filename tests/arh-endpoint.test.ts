import { describe, expect, it } from "vitest";
import { arhBaseUrl } from "@/lib/services/arh-endpoint";

describe("ARH peer endpoint", () => {
  it("accepts HTTPS staging endpoints", () => {
    expect(arhBaseUrl("https://staging.example.test/api/integrations/v1/")).toBe("https://staging.example.test/api/integrations/v1");
  });
  it("rejects unsafe endpoints", () => {
    for (const url of ["http://example.test/api/integrations/v1", "https://user:pass@example.test/api/integrations/v1", "https://example.test/api/integrations/v1?x=1", "https://example.test/other"]) {
      expect(() => arhBaseUrl(url)).toThrow();
    }
  });
});
