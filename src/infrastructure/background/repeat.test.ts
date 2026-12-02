import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { repeat } from "./repeat";

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("runs at once, then every interval, never overlapping itself", async () => {
  let running = 0;
  let most = 0;
  let runs = 0;
  const stop = repeat(
    "test",
    async () => {
      runs += 1;
      running += 1;
      most = Math.max(most, running);
      await new Promise((resolve) => setTimeout(resolve, 3_000));
      running -= 1;
    },
    1_000,
  );
  await vi.advanceTimersByTimeAsync(10_000);
  stop();
  // Each run takes 3 s and the next waits 1 s after it ends.
  expect(runs).toBe(3);
  expect(most).toBe(1);
});

it("keeps going after a failure, and logs it without its message", async () => {
  let runs = 0;
  const stop = repeat(
    "test",
    async () => {
      runs += 1;
      throw new Error("secret-value");
    },
    1_000,
  );
  await vi.advanceTimersByTimeAsync(2_500);
  stop();
  expect(runs).toBe(3);
  const logged = vi.mocked(console.error).mock.calls.map(([line]) => String(line));
  expect(logged).toHaveLength(3);
  expect(logged.join("\n")).not.toContain("secret-value");
});

it("runs again at once while work says more is waiting", async () => {
  let runs = 0;
  const stop = repeat("test", async () => ++runs < 4, 60_000);
  await vi.advanceTimersByTimeAsync(10);
  stop();
  expect(runs).toBe(4);
});

it("stops when asked", async () => {
  let runs = 0;
  const stop = repeat("test", async () => void (runs += 1), 1_000);
  await vi.advanceTimersByTimeAsync(10);
  stop();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(runs).toBe(1);
});
