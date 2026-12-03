import { describe, expect, it } from "vitest";

import { compareRanks, fixedKey, isRankKey, rankBetween, spacedRanks } from "./rank";

function sorted(keys: string[]): string[] {
  return [...keys].sort(compareRanks);
}

describe("rank keys (D15)", () => {
  it("finds a key between two, before the first and after the last", () => {
    expect(rankBetween(null, null)).toBe("V");
    const after = rankBetween("V", null);
    expect(compareRanks(after, "V")).toBe(1);
    const before = rankBetween(null, "V");
    expect(compareRanks(before, "V")).toBe(-1);
    const middle = rankBetween("V", "W");
    expect(compareRanks("V", middle)).toBe(-1);
    expect(compareRanks(middle, "W")).toBe(-1);
  });

  it("handles keys that share digits, and neighbours with no digit between", () => {
    for (const [a, b] of [
      ["1", "2"],
      ["V1", "V2"],
      ["0001", "0002"],
      ["Vz", "W"],
      ["V", "V1"],
      [null, "1"],
      [null, "0001"],
      ["zz", null],
      ["zzzz", null],
    ] as const) {
      const key = rankBetween(a, b);
      expect(isRankKey(key)).toBe(true);
      if (a !== null) expect(compareRanks(a, key)).toBe(-1);
      if (b !== null) expect(compareRanks(key, b)).toBe(-1);
    }
  });

  it("refuses keys out of order, equal keys and invalid keys", () => {
    expect(() => rankBetween("W", "V")).toThrow();
    expect(() => rankBetween("V", "V")).toThrow();
    expect(() => rankBetween("V0", null)).toThrow();
    expect(() => rankBetween("", null)).toThrow();
    expect(() => rankBetween("a-b", null)).toThrow();
  });

  it("keeps order over many random moves, and grows slowly", () => {
    let seed = 7;
    const random = () => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed / 2 ** 31;
    };
    const keys: string[] = [rankBetween(null, null)];
    for (let i = 0; i < 2000; i += 1) {
      const at = Math.floor(random() * (keys.length + 1));
      const key = rankBetween(at === 0 ? null : keys[at - 1], at === keys.length ? null : keys[at]);
      keys.splice(at, 0, key);
    }
    expect(new Set(keys).size).toBe(keys.length);
    expect(sorted(keys)).toEqual(keys);
    expect(Math.max(...keys.map((key) => key.length))).toBeLessThan(10);
  });

  it("grows by about one digit every five or six drops into the same gap", () => {
    let low = "V";
    const high = "W";
    for (let i = 0; i < 60; i += 1) {
      const key = rankBetween(low, high);
      expect(compareRanks(low, key)).toBe(-1);
      low = key;
    }
    expect(low.length).toBeLessThanOrEqual(14);
  });

  it("spaces keys evenly, in order, after a prefix", () => {
    for (const count of [1, 2, 10, 61, 500, 20_000]) {
      const keys = spacedRanks(count);
      expect(keys).toHaveLength(count);
      expect(new Set(keys).size).toBe(count);
      expect(sorted(keys)).toEqual(keys);
      expect(keys.every(isRankKey)).toBe(true);
    }
    const prefixed = spacedRanks(5, "k");
    expect(prefixed.every((key) => key.startsWith("k") && compareRanks(key, "k") === 1)).toBe(true);
    expect(spacedRanks(0)).toEqual([]);
  });

  it("writes fixed keys without trailing zeros, as the migration does", () => {
    expect(fixedKey(1, 5)).toBe("00001");
    expect(fixedKey(62, 5)).toBe("0001");
    expect(fixedKey(62 ** 4, 5)).toBe("1");
    expect(() => fixedKey(0, 3)).toThrow();
  });
});
