import { describe, expect, it } from "vitest";

import {
  foldColumn,
  moveGadget,
  normalizeDashboardDescription,
  normalizeDashboardName,
  normalizeNote,
  noteParts,
  parseGadget,
} from "./dashboard-rules";

const id = "3f0c6a0e-6c1e-4f43-9a51-6a1b2c3d4e5f";

describe("dashboard names and descriptions (D14)", () => {
  it("accepts 1 to 100 characters on one line", () => {
    expect(normalizeDashboardName("  Team  ")).toBe("Team");
    expect(normalizeDashboardName("")).toBeNull();
    expect(normalizeDashboardName("a".repeat(101))).toBeNull();
    expect(normalizeDashboardName("two\nlines")).toBeNull();
  });

  it("keeps line breaks in a description of up to 500", () => {
    expect(normalizeDashboardDescription("one\r\ntwo ")).toBe("one\ntwo");
    expect(normalizeDashboardDescription("a".repeat(501))).toBeNull();
    expect(normalizeDashboardDescription("bell\u0007")).toBeNull();
    expect(normalizeDashboardDescription("")).toBe("");
  });
});

describe("gadget settings (D18)", () => {
  it("checks each type's settings", () => {
    expect(parseGadget("filter-results", { source: { kind: "project", projectId: id }, columns: ["key"], rows: 10 })).not.toBeNull();
    expect(parseGadget("filter-results", { source: { kind: "project", projectId: id }, columns: [], rows: 7 })).toBeNull();
    expect(parseGadget("count-by-field", { source: { kind: "filter", filterId: id }, field: "status", chart: "pie" })).not.toBeNull();
    expect(parseGadget("count-by-field", { source: { kind: "filter", filterId: id }, field: `field:${id}`, chart: "bar" })).not.toBeNull();
    expect(parseGadget("count-by-field", { source: { kind: "filter", filterId: id }, field: "description", chart: "bar" })).toBeNull();
    expect(parseGadget("assigned-to-me", {})).toEqual({ type: "assigned-to-me", settings: {} });
    expect(parseGadget("activity", { source: { kind: "projects", projectIds: [] } })).toBeNull();
    expect(parseGadget("sprint-burndown", { projectId: id, unit: "count" })).not.toBeNull();
    expect(parseGadget("created-vs-resolved", { source: { kind: "project", projectId: id }, days: 14 })).toBeNull();
    expect(parseGadget("unknown", {})).toBeNull();
  });

  it("refuses anything extra, such as results or another person's ID", () => {
    expect(parseGadget("assigned-to-me", { userId: id })).toBeNull();
    expect(parseGadget("sprint-burndown", { projectId: id, unit: "count", sprintId: id })).toBeNull();
  });

  it("keeps a note's line breaks and trims it", () => {
    expect(parseGadget("text-note", { text: " Hello\r\nthere " })).toEqual({ type: "text-note", settings: { text: "Hello\nthere" } });
    expect(parseGadget("text-note", { text: "   " })).toBeNull();
    expect(normalizeNote("a".repeat(2001))).toBeNull();
    expect(normalizeNote("a".repeat(2000))).not.toBeNull();
  });
});

describe("note links (D24)", () => {
  it("links https addresses only, without ending punctuation", () => {
    expect(noteParts("See https://example.com/a?b=1. And http://x.test or javascript:alert(1)")).toEqual([
      { kind: "text", text: "See " },
      { kind: "link", href: "https://example.com/a?b=1" },
      { kind: "text", text: ". And http://x.test or javascript:alert(1)" },
    ]);
    expect(noteParts("<script>https://ok.test</script>")).toEqual([
      { kind: "text", text: "<script>" },
      { kind: "link", href: "https://ok.test" },
      { kind: "text", text: "</script>" },
    ]);
  });
});

describe("gadget places (D16)", () => {
  const gadgets = [
    { id: "a", column: 0, position: 0 },
    { id: "b", column: 0, position: 1 },
    { id: "c", column: 1, position: 0 },
  ];

  it("moves a gadget within and between columns, numbering each column from 0", () => {
    expect(moveGadget(gadgets, "b", { column: 0, index: 0 })).toEqual([
      { id: "b", column: 0, position: 0 },
      { id: "a", column: 0, position: 1 },
      { id: "c", column: 1, position: 0 },
    ]);
    expect(moveGadget(gadgets, "a", { column: 1, index: 5 })).toEqual([
      { id: "b", column: 0, position: 0 },
      { id: "c", column: 1, position: 0 },
      { id: "a", column: 1, position: 1 },
    ]);
  });

  it("folds columns into the last one when the layout narrows", () => {
    expect(foldColumn(2, 1)).toBe(0);
    expect(foldColumn(1, 3)).toBe(1);
  });
});
