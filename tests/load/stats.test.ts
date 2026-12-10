import { describe, expect, it } from "vitest";

import { Recorder, StepError, growth, percentile, summarize, weighted } from "./stats";

describe("percentile", () => {
  it("takes the nearest rank", () => {
    const values = Array.from({ length: 100 }, (_, index) => index + 1);
    expect(percentile(values, 0.5)).toBe(50);
    expect(percentile(values, 0.95)).toBe(95);
    expect(percentile(values, 0.99)).toBe(99);
    expect(percentile(values, 1)).toBe(100);
    expect(percentile([7], 0.95)).toBe(7);
    expect(percentile([], 0.5)).toBeNaN();
  });
});

describe("summarize", () => {
  it("leaves failures out of the times and counts their codes", () => {
    const summary = summarize("page", [
      { kind: "page", phase: "steady", at: 0, ms: 100, ok: true },
      { kind: "page", phase: "steady", at: 0, ms: 300, ok: true },
      { kind: "page", phase: "steady", at: 0, ms: 9_000, ok: false, code: "429" },
      { kind: "page", phase: "steady", at: 0, ms: 9_000, ok: false, code: "429" },
    ]);
    expect(summary).toMatchObject({ count: 4, failures: 2, median: 100, max: 300, codes: { "429": 2 } });
  });
});

describe("Recorder", () => {
  it("keeps samples apart by phase", async () => {
    let now = 0;
    const recorder = new Recorder(() => now);
    await recorder.time("page", async () => {
      now += 40;
    });
    recorder.phase = "steady";
    await expect(
      recorder.time("page", async () => {
        now += 10;
        throw new StepError("500");
      }),
    ).rejects.toThrow("500");
    expect(recorder.summaries("ramp")).toMatchObject([{ kind: "page", count: 1, median: 40 }]);
    expect(recorder.summaries("steady")).toMatchObject([{ kind: "page", count: 1, failures: 1, codes: { "500": 1 } }]);
  });

  it("never records an error's message, which may hold content", async () => {
    const recorder = new Recorder();
    await recorder.time("page", async () => {
      throw new Error("A secret title");
    }).catch(() => undefined);
    expect(JSON.stringify(recorder.samples)).not.toContain("secret");
  });
});

describe("weighted", () => {
  it("picks in proportion to the weights", () => {
    let value = 0;
    const counts = { a: 0, b: 0 };
    for (let index = 0; index < 1_000; index += 1) {
      value = (index + 0.5) / 1_000;
      counts[weighted({ a: 3, b: 1 }, () => value)] += 1;
    }
    expect(counts).toEqual({ a: 750, b: 250 });
  });
});

describe("growth", () => {
  it("compares the first and the last minute", () => {
    const series: [number, number][] = Array.from({ length: 11 }, (_, minute) => [minute * 60_000, 100 + minute]);
    expect(growth(series)).toBeCloseTo((110 + 109) / 2 / ((100 + 101) / 2) - 1);
    expect(growth([[0, 5]])).toBe(0);
  });
});
