import { describe, expect, it } from "vitest";

import {
  mapStatus,
  normalizeNewKey,
  planMoveDrops,
  TRASH_DAYS,
  trashDaysLeft,
  trashExpiry,
} from "./lifecycle-rules";

const day = 24 * 60 * 60 * 1000;

describe("trash", () => {
  const deleted = new Date("2026-12-01T12:00:00Z");

  it("counts whole days left, rounding up, never below zero", () => {
    expect(trashDaysLeft(deleted, deleted)).toBe(TRASH_DAYS);
    expect(trashDaysLeft(deleted, new Date(deleted.getTime() + 1 * day + 1))).toBe(TRASH_DAYS - 1);
    expect(trashDaysLeft(deleted, new Date(deleted.getTime() + TRASH_DAYS * day))).toBe(0);
    expect(trashDaysLeft(deleted, new Date(deleted.getTime() + 90 * day))).toBe(0);
  });

  it("expires after exactly 30 days", () => {
    expect(trashExpiry(deleted).getTime() - deleted.getTime()).toBe(30 * day);
  });
});

describe("normalizeNewKey", () => {
  it("accepts 2 to 10 letters in any case and refuses the rest", () => {
    expect(normalizeNewKey(" web ")).toBe("WEB");
    expect(normalizeNewKey("ABCDEFGHIJ")).toBe("ABCDEFGHIJ");
    for (const bad of ["", "A", "ABCDEFGHIJK", "AB1", "A-B", "ÄÖ", "AB CD"]) {
      expect(normalizeNewKey(bad)).toBeNull();
    }
  });
});

describe("planMoveDrops", () => {
  const nothing = {
    components: [],
    versions: [],
    unusedFields: [],
    hasEpic: false,
    inSprint: false,
    assigneeUnavailable: false,
    assigneeName: null,
    statusChange: null,
  };

  it("lists nothing when everything fits", () => {
    expect(planMoveDrops(nothing)).toEqual([]);
  });

  it("lists what is dropped, by kind", () => {
    const drops = planMoveDrops({
      ...nothing,
      components: ["API"],
      versions: ["1.0"],
      unusedFields: ["Browser"],
      hasEpic: true,
      inSprint: true,
      assigneeUnavailable: true,
      assigneeName: "Ada",
      statusChange: { from: "Selected", to: "To do" },
    });
    expect(drops.map((drop) => drop.kind)).toEqual([
      "component",
      "version",
      "field",
      "epic",
      "sprint",
      "assignee",
      "status",
    ]);
  });

  it("does not name an assignee who stays", () => {
    expect(planMoveDrops({ ...nothing, assigneeName: "Ada" })).toEqual([]);
  });
});

describe("mapStatus", () => {
  const targets = [
    { id: "a", name: "To do" },
    { id: "b", name: "In progress" },
    { id: "c", name: "Done" },
  ];

  it("matches by name without regard to case", () => {
    expect(mapStatus(" in PROGRESS ", targets, "a")?.id).toBe("b");
  });

  it("falls back to the initial status", () => {
    expect(mapStatus("In review", targets, "a")?.id).toBe("a");
  });
});
