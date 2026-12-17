import { describe, expect, it } from "vitest";
import { createArhRateLimiter } from "@/lib/services/arh-rate-limit";

describe("ARH integration rate limits", () => {
  it("returns 429 with Retry-After after the exchange budget", async () => {
    const limit = createArhRateLimiter(() => 1000);
    for (let i = 0; i < 30; i++) expect(limit("exchange")).toBeNull();
    const response = limit("exchange");
    expect(response?.status).toBe(429);
    expect(response?.headers.get("Retry-After")).toBe("60");
    expect(await response?.json()).toEqual({ error: "rate_limited" });
  });
  it("resets the budget after one minute", () => {
    let now = 1000;
    const limit = createArhRateLimiter(() => now);
    for (let i = 0; i < 60; i++) limit("confirm");
    now += 59_000;
    expect(limit("confirm")?.headers.get("Retry-After")).toBe("1");
    now += 1000;
    expect(limit("confirm")).toBeNull();
  });
  it("keeps operation budgets independent", () => {
    const limit = createArhRateLimiter(() => 1000);
    for (let i = 0; i < 120; i++) limit("ping");
    expect(limit("ping")?.status).toBe(429);
    expect(limit("revoke")).toBeNull();
    expect(limit("recovery")).toBeNull();
    for (let i = 0; i < 60; i++) expect(limit("availability")).toBeNull();
    expect(limit("availability")?.status).toBe(429);
    expect(limit("revoke")).toBeNull();
    for (let i = 0; i < 60; i++) expect(limit("reservationWrite")).toBeNull();
    expect(limit("reservationWrite")?.status).toBe(429);
    for (let i = 0; i < 120; i++) expect(limit("reservationRead")).toBeNull();
    expect(limit("reservationRead")?.status).toBe(429);
  });
});
