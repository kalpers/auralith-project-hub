import { describe, expect, it } from "vitest";

import { formatValue, labelIndexes, longDay, niceTicks, pieArcs, shortDay, strokeClass } from "./chart-scale";

describe("chart scales (Phase 16 D1)", () => {
  it("rounds the value axis up to a nice number", () => {
    expect(niceTicks(9)).toEqual([0, 2.5, 5, 7.5, 10]);
    expect(niceTicks(13)).toEqual([0, 5, 10, 15]);
    expect(niceTicks(100)).toEqual([0, 25, 50, 75, 100]);
    expect(niceTicks(0)).toEqual([0, 1]);
    expect(niceTicks(0.4)).toEqual([0, 0.1, 0.2, 0.3, 0.4]);
  });

  it("prints a few labels evenly, always the first and last", () => {
    expect(labelIndexes(3, 6)).toEqual([0, 1, 2]);
    expect(labelIndexes(30, 4)).toEqual([0, 10, 19, 29]);
    expect(labelIndexes(0, 4)).toEqual([]);
  });

  it("writes days and values for people", () => {
    expect(shortDay("2026-12-06")).toBe("Dec 6");
    expect(longDay("2026-01-31")).toBe("Jan 31, 2026");
    expect(shortDay("WEB-1")).toBe("WEB-1");
    expect(formatValue(2.3333)).toBe("2.33");
    expect(formatValue(null)).toBe("–");
  });

  it("draws pie slices clockwise and a whole circle for one slice", () => {
    expect(pieArcs([1, 1], 50, 60)).toHaveLength(2);
    expect(pieArcs([5], 50, 60)[0]).toContain("A 50 50 0 1 1");
    expect(pieArcs([0, 0], 50, 60)).toEqual(["", ""]);
  });

  it("takes series colors in a fixed order", () => {
    expect(strokeClass(0)).toBe("stroke-chart-1");
    expect(strokeClass(9)).toBe("stroke-chart-2");
    expect(strokeClass("done")).toBe("stroke-success");
  });
});
