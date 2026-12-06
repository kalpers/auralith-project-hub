import { describe, expect, it } from "vitest";

import {
  BUILT_IN_LINK_KEYS,
  BUILT_IN_LINK_TYPES,
  BUILT_IN_TYPES,
  canonicalJson,
  datesInOrder,
  describeProgress,
  linkPhrase,
  percentOf,
  storedLink,
  DEFAULT_PRIORITIES,
  formatItemKey,
  MAX_LABELS,
  mayChangeType,
  mayHaveParent,
  normalizeDueDate,
  normalizeLabels,
  normalizeSummary,
  normalizeTypeName,
  parseItemKey,
  sameFieldValue,
  splitLabels,
  TEMPLATE_TYPES,
} from "./item-rules";

describe("item types and templates (2.1, 1.3, D1, D2)", () => {
  it("has the five built-in types: Epic at epic level, Subtask at subtask level (Phase 9 D1)", () => {
    expect(BUILT_IN_TYPES.map((type) => type.name)).toEqual([
      "Epic",
      "Story",
      "Task",
      "Bug",
      "Subtask",
    ]);
    expect(BUILT_IN_TYPES.filter((type) => type.level === "subtask").map((t) => t.builtIn)).toEqual([
      "subtask",
    ]);
    expect(BUILT_IN_TYPES.filter((type) => type.level === "epic").map((t) => t.builtIn)).toEqual(["epic"]);
  });

  it("gives Scrum and Kanban every type, and Basic task, bug and subtask", () => {
    expect(TEMPLATE_TYPES.scrum).toEqual(["epic", "story", "task", "bug", "subtask"]);
    expect(TEMPLATE_TYPES.kanban).toEqual(TEMPLATE_TYPES.scrum);
    expect(TEMPLATE_TYPES.basic).toEqual(["task", "bug", "subtask"]);
  });

  it("seeds five priorities, highest first (C4)", () => {
    expect(DEFAULT_PRIORITIES).toEqual(["Highest", "High", "Medium", "Low", "Lowest"]);
  });

  it("checks type names", () => {
    expect(normalizeTypeName("  Spike ")).toBe("Spike");
    expect(normalizeTypeName("")).toBeNull();
    expect(normalizeTypeName("x".repeat(41))).toBeNull();
    expect(normalizeTypeName("a\u0007b")).toBeNull();
  });
});

describe("keys (2.2, D4)", () => {
  it("reads a key in any case", () => {
    expect(parseItemKey("WEB-12")).toEqual({ projectKey: "WEB", number: 12 });
    expect(parseItemKey("web-12")).toEqual({ projectKey: "WEB", number: 12 });
    expect(parseItemKey(" ABCDEFGHIJ-999999999 ")).toEqual({
      projectKey: "ABCDEFGHIJ",
      number: 999_999_999,
    });
  });

  it("refuses anything else", () => {
    for (const input of ["W-1", "ABCDEFGHIJK-1", "WEB-0", "WEB-012", "WEB-", "WEB12", "WEB-1x", "WÉB-1", "WEB-1234567890"]) {
      expect(parseItemKey(input), input).toBeNull();
    }
  });

  it("formats a key", () => {
    expect(formatItemKey("WEB", 7)).toBe("WEB-7");
  });
});

describe("summaries, labels and due dates (D5, D6)", () => {
  it("trims a summary and refuses empty, long or multi-line ones", () => {
    expect(normalizeSummary("  Fix the gauge  ")).toBe("Fix the gauge");
    expect(normalizeSummary("   ")).toBeNull();
    expect(normalizeSummary("x".repeat(255))).toHaveLength(255);
    expect(normalizeSummary("x".repeat(256))).toBeNull();
    expect(normalizeSummary("one\ntwo")).toBeNull();
  });

  it("keeps labels as first typed, without repeats in another case", () => {
    expect(normalizeLabels(["Backend", "backend", " ui ", "", "v2.1_beta-3"])).toEqual([
      "Backend",
      "ui",
      "v2.1_beta-3",
    ]);
    expect(normalizeLabels(["café"])).toEqual(["café"]);
  });

  it("refuses labels with spaces, commas or symbols, long labels and too many", () => {
    expect(normalizeLabels(["two words"])).toBeNull();
    expect(normalizeLabels(["a,b"])).toBeNull();
    expect(normalizeLabels(["<b>"])).toBeNull();
    expect(normalizeLabels(["x".repeat(51)])).toBeNull();
    expect(normalizeLabels(Array.from({ length: MAX_LABELS + 1 }, (_, i) => `l${i}`))).toBeNull();
    expect(normalizeLabels(Array.from({ length: MAX_LABELS }, (_, i) => `l${i}`))).toHaveLength(
      MAX_LABELS,
    );
  });

  it("splits a typed list of labels", () => {
    expect(splitLabels(" one, two  three,,")).toEqual(["one", "two", "three"]);
  });

  it("accepts only real calendar days", () => {
    expect(normalizeDueDate("2027-02-28")).toBe("2027-02-28");
    expect(normalizeDueDate("2028-02-29")).toBe("2028-02-29");
    expect(normalizeDueDate("2027-02-29")).toBeNull();
    expect(normalizeDueDate("2027-13-01")).toBeNull();
    expect(normalizeDueDate("2027-1-1")).toBeNull();
    expect(normalizeDueDate("tomorrow")).toBeNull();
  });
});

describe("subtasks and types (2.5, D8, D9)", () => {
  const project = "p1";
  it("lets a standard item have no parent, or an epic in the same project (Phase 9 D2)", () => {
    expect(mayHaveParent("standard", null, project)).toBe(true);
    expect(mayHaveParent("standard", { level: "standard", projectId: project }, project)).toBe(false);
    expect(mayHaveParent("standard", { level: "subtask", projectId: project }, project)).toBe(false);
    expect(mayHaveParent("standard", { level: "epic", projectId: project }, project)).toBe(true);
    expect(mayHaveParent("standard", { level: "epic", projectId: "p2" }, project)).toBe(false);
  });

  it("gives an epic no parent (Phase 9 D2)", () => {
    expect(mayHaveParent("epic", null, project)).toBe(true);
    expect(mayHaveParent("epic", { level: "epic", projectId: project }, project)).toBe(false);
    expect(mayHaveParent("epic", { level: "standard", projectId: project }, project)).toBe(false);
  });

  it("puts a subtask under a standard item in the same project only", () => {
    expect(mayHaveParent("subtask", { level: "standard", projectId: project }, project)).toBe(true);
    expect(mayHaveParent("subtask", null, project)).toBe(false);
    expect(mayHaveParent("subtask", { level: "subtask", projectId: project }, project)).toBe(false);
    expect(mayHaveParent("subtask", { level: "standard", projectId: "p2" }, project)).toBe(false);
    expect(mayHaveParent("subtask", { level: "epic", projectId: project }, project)).toBe(false);
  });

  it("changes type only within a level", () => {
    expect(mayChangeType("standard", "standard")).toBe(true);
    expect(mayChangeType("subtask", "subtask")).toBe(true);
    expect(mayChangeType("standard", "subtask")).toBe(false);
    expect(mayChangeType("subtask", "standard")).toBe(false);
    expect(mayChangeType("epic", "standard")).toBe(false);
    expect(mayChangeType("standard", "epic")).toBe(false);
    expect(mayChangeType("epic", "epic")).toBe(true);
  });
});

describe("per-field conflicts (2.9, D15)", () => {
  it("compares JSON whatever order its keys were stored in", () => {
    expect(canonicalJson({ b: 1, a: [{ d: 2, c: 3 }] })).toBe('{"a":[{"c":3,"d":2}],"b":1}');
    const shown = { type: "doc", content: [{ type: "paragraph", content: [{ text: "x", type: "text" }] }] };
    const stored = { content: [{ content: [{ type: "text", text: "x" }], type: "paragraph" }], type: "doc" };
    expect(sameFieldValue("description", shown, stored)).toBe(true);
  });

  it("sees a different value as a conflict", () => {
    expect(sameFieldValue("summary", "Old", "New")).toBe(false);
    expect(sameFieldValue("assignee", null, "someone")).toBe(false);
    expect(sameFieldValue("dueDate", undefined, null)).toBe(true);
  });

  it("compares labels as a set, without regard to case or order", () => {
    expect(sameFieldValue("labels", ["b", "A"], ["a", "B"])).toBe(true);
    expect(sameFieldValue("labels", ["a"], ["a", "b"])).toBe(false);
  });

  it("compares components and versions as sets of IDs (Phase 15 D4, D10)", () => {
    const a = "00000000-0000-4000-8000-000000000001";
    const b = "00000000-0000-4000-8000-000000000002";
    expect(sameFieldValue("components", [b, a], [a, b])).toBe(true);
    expect(sameFieldValue("fixVersions", [a], [a, b])).toBe(false);
    expect(sameFieldValue("affectsVersions", [], [])).toBe(true);
  });
});

describe("start and due dates (Phase 9 C1, D20)", () => {
  it("needs the start on or before the due date when both are set", () => {
    expect(datesInOrder("2027-01-01", "2027-01-31")).toBe(true);
    expect(datesInOrder("2027-01-31", "2027-01-31")).toBe(true);
    expect(datesInOrder("2027-02-01", "2027-01-31")).toBe(false);
    expect(datesInOrder(null, "2027-01-31")).toBe(true);
    expect(datesInOrder("2027-02-01", null)).toBe(true);
    expect(datesInOrder(null, null)).toBe(true);
  });
});

describe("links (2.6, Phase 9 D7 to D10)", () => {
  it("has the four built-in link types, with only Relates reading the same both ways", () => {
    expect(BUILT_IN_LINK_TYPES.map((type) => type.builtIn)).toEqual(["blocks", "relates", "duplicates", "clones"]);
    expect(BUILT_IN_LINK_KEYS).toEqual(["blocks", "relates", "duplicates", "clones"]);
    expect(BUILT_IN_LINK_TYPES.filter((type) => type.symmetric).map((type) => type.builtIn)).toEqual(["relates"]);
    for (const type of BUILT_IN_LINK_TYPES) {
      expect(type.outward.length).toBeLessThanOrEqual(40);
      expect(type.inward.length).toBeLessThanOrEqual(40);
    }
  });

  it("stores a directed link as given, and a symmetric one in one order", () => {
    expect(storedLink(false, "b", "a")).toEqual({ sourceItemId: "b", targetItemId: "a" });
    expect(storedLink(false, "a", "b")).toEqual({ sourceItemId: "a", targetItemId: "b" });
    expect(storedLink(true, "b", "a")).toEqual({ sourceItemId: "a", targetItemId: "b" });
    expect(storedLink(true, "a", "b")).toEqual({ sourceItemId: "a", targetItemId: "b" });
  });

  it("reads outward from the source and inward from the target", () => {
    const blocks = { outward: "blocks", inward: "is blocked by" };
    expect(linkPhrase(blocks, { sourceItemId: "a" }, "a")).toBe("blocks");
    expect(linkPhrase(blocks, { sourceItemId: "a" }, "b")).toBe("is blocked by");
  });
});

describe("epic progress (6.2, Phase 9 D5)", () => {
  const none = { items: 0, done: 0, estimate: 0, doneEstimate: 0, unestimated: 0 };

  it("rounds down to whole percents, and gives nothing out of nothing", () => {
    expect(percentOf(0, 0)).toBe(0);
    expect(percentOf(1, 3)).toBe(33);
    expect(percentOf(2, 3)).toBe(66);
    expect(percentOf(3, 3)).toBe(100);
  });

  it("says done items and done estimate, with unestimated items apart", () => {
    expect(describeProgress(none, "points")).toBe("No items yet");
    expect(describeProgress({ ...none, items: 1, unestimated: 1 }, "points")).toBe("0 of 1 item done, none estimated");
    expect(
      describeProgress({ items: 4, done: 1, estimate: 8, doneEstimate: 3, unestimated: 1 }, "points"),
    ).toBe("1 of 4 items done; 3 of 8 points done, 1 not estimated");
    expect(describeProgress({ items: 2, done: 2, estimate: 1.5, doneEstimate: 1.5, unestimated: 0 }, "hours")).toBe(
      "2 of 2 items done; 1.5 of 1.5 hours done",
    );
  });
});
