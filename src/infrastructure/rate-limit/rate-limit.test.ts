import { describe, expect, it, vi } from "vitest";

vi.mock("@/config/runtime", () => ({ areRateLimitsOn: () => true }));

import { enforceLimit, LIMITS, RateLimitedError, RateLimiter } from "./rate-limit";

const clock = () => {
  let now = 1_000_000;
  return { now: () => now, advance: (ms: number) => (now += ms) };
};

describe("RateLimiter (Phase 20 D13)", () => {
  it("allows up to the limit in a window, then says how long to wait", () => {
    const time = clock();
    const limiter = new RateLimiter(time.now);
    for (let i = 0; i < LIMITS.comment.limit; i++) expect(limiter.take("comment", "a")).toBe(0);
    expect(limiter.take("comment", "a")).toBe(60);
    time.advance(59_500);
    expect(limiter.take("comment", "a")).toBe(1);
    time.advance(500);
    expect(limiter.take("comment", "a")).toBe(0);
  });

  it("counts each key and each limit apart", () => {
    const limiter = new RateLimiter(clock().now);
    for (let i = 0; i < LIMITS.comment.limit; i++) limiter.take("comment", "a");
    expect(limiter.take("comment", "a")).toBeGreaterThan(0);
    expect(limiter.take("comment", "b")).toBe(0);
    expect(limiter.take("search", "a")).toBe(0);
  });

  it("forgets windows once they end", () => {
    const time = clock();
    const limiter = new RateLimiter(time.now);
    for (let i = 0; i < 999; i++) limiter.take("request", `person-${i}`);
    time.advance(60 * 60_000);
    limiter.take("request", "last");
    expect(limiter.size).toBe(1);
  });
});

describe("enforceLimit", () => {
  it("throws with the wait, and logs only the first refusal in a window", () => {
    const limiter = new RateLimiter(clock().now);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const subject = { address: "203.0.113.9" };
    for (let i = 0; i < LIMITS["sign-in"].limit; i++) enforceLimit("sign-in", subject, limiter);
    for (let i = 0; i < 3; i++) {
      expect(() => enforceLimit("sign-in", subject, limiter)).toThrow(RateLimitedError);
    }
    expect(warn).toHaveBeenCalledTimes(1);
    expect(JSON.parse(warn.mock.calls[0][0] as string)).toMatchObject({
      level: "warn",
      limit: "sign-in",
      address: "203.0.113.9",
    });
    warn.mockRestore();
  });

  it("does nothing without the key its limit counts by", () => {
    const limiter = new RateLimiter(clock().now);
    for (let i = 0; i < 1000; i++) enforceLimit("comment", { address: "203.0.113.9" }, limiter);
    expect(limiter.size).toBe(0);
  });
});
