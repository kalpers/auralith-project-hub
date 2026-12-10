import { describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/config/runtime", () => ({ areRateLimitsOn: () => true, trustedProxyHops: () => 0 }));

import { LIMITS, RateLimiter, type LimitName } from "@/infrastructure/rate-limit/rate-limit";

import { waitText } from "./rate-limits";

describe("what a person is told when a limit is reached (Phase 20 D14)", () => {
  it("says in a minute or in N minutes, rounding up", () => {
    expect(waitText(1)).toBe("in a minute");
    expect(waitText(60)).toBe("in a minute");
    expect(waitText(61)).toBe("in 2 minutes");
    expect(waitText(15 * 60)).toBe("in 15 minutes");
  });
});

describe("every limit (Phase 20 D13)", () => {
  it.each(Object.keys(LIMITS) as LimitName[])("%s refuses the request after its count and allows it after its window", (name) => {
    let now = 5_000_000;
    const limiter = new RateLimiter(() => now);
    const { limit, windowMs } = LIMITS[name];
    for (let count = 0; count < limit; count += 1) expect(limiter.take(name, "someone")).toBe(0);
    const wait = limiter.take(name, "someone");
    expect(wait).toBeGreaterThan(0);
    expect(wait).toBeLessThanOrEqual(Math.ceil(windowMs / 1000));
    // Someone else is not held up by it.
    expect(limiter.take(name, "another")).toBe(0);
    now += windowMs;
    expect(limiter.take(name, "someone")).toBe(0);
  });

  it("holds the limits the plan sets", () => {
    expect(LIMITS["sign-in"]).toMatchObject({ by: "address", limit: 30, windowMs: 15 * 60_000 });
    expect(LIMITS["account-links"]).toMatchObject({ by: "address", limit: 10, windowMs: 15 * 60_000 });
    expect(LIMITS.address).toMatchObject({ by: "address", limit: 600, windowMs: 60_000 });
    expect(LIMITS.request).toMatchObject({ by: "person", limit: 300, windowMs: 60_000 });
    expect(LIMITS.comment).toMatchObject({ by: "person", limit: 30, windowMs: 60_000 });
    expect(LIMITS.upload).toMatchObject({ by: "person", limit: 60, windowMs: 3_600_000 });
    expect(LIMITS.import).toMatchObject({ by: "person", limit: 20, windowMs: 3_600_000 });
    expect(LIMITS.export).toMatchObject({ by: "person", limit: 30, windowMs: 3_600_000 });
    expect(LIMITS["bulk-edit"]).toMatchObject({ by: "person", limit: 20, windowMs: 3_600_000 });
    expect(LIMITS.search).toMatchObject({ by: "person", limit: 60, windowMs: 60_000 });
    expect(LIMITS["live-connection"]).toMatchObject({ by: "person", limit: 30, windowMs: 60_000 });
  });
});
