import { describe, expect, it } from "vitest";

import { neighbourRank, normalizeLinkPhrase, normalizeListName } from "./list-rules";

describe("global list rules", () => {
  it("accepts one-line names up to 60 characters and trims them", () => {
    expect(normalizeListName("  Urgent ")).toBe("Urgent");
    expect(normalizeListName("a".repeat(60))).toBe("a".repeat(60));
  });

  it("refuses empty, long and multi-line names and control characters", () => {
    expect(normalizeListName("   ")).toBeNull();
    expect(normalizeListName("a".repeat(61))).toBeNull();
    expect(normalizeListName("two\nlines")).toBeNull();
    expect(normalizeListName("tab\there")).toBeNull();
  });

  it("limits link phrases to 40 characters", () => {
    expect(normalizeLinkPhrase("is blocked by")).toBe("is blocked by");
    expect(normalizeLinkPhrase("a".repeat(41))).toBeNull();
  });

  it("finds the neighbour a move swaps with", () => {
    expect(neighbourRank([1, 2, 3], 2, "up")).toBe(1);
    expect(neighbourRank([1, 2, 3], 2, "down")).toBe(3);
    expect(neighbourRank([1, 2, 3], 1, "up")).toBeNull();
    expect(neighbourRank([1, 2, 3], 3, "down")).toBeNull();
    expect(neighbourRank([1, 5, 9], 5, "up")).toBe(1);
  });
});
