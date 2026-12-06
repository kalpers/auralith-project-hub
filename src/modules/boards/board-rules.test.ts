import { describe, expect, it } from "vitest";

import type { ProjectPermission } from "@/modules/permissions/project-permissions";

import {
  CARDS_PER_COLUMN,
  dropTargets,
  freeColumnName,
  hiddenAsOldDone,
  MAX_CARDS_PER_COLUMN,
  MAX_COLUMNS,
  newColumnPosition,
  normalizeColumnName,
  overLimit,
  parseBoardView,
  starterColumns,
  validateBoard,
  type BoardSettings,
} from "./board-rules";

const S = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333"];
const column = (id: string, name: string, statusIds: string[] = [], limit: number | null = null) => ({
  id,
  name,
  limit,
  statusIds,
});
const codes = (settings: BoardSettings, kind: "scrum" | "kanban" = "kanban") =>
  validateBoard(settings, kind, S).map((problem) => problem.code);

describe("board settings (D7)", () => {
  it("accepts a valid board, with statuses left off and an empty column", () => {
    expect(
      codes({ columns: [column("a", "To do", [S[0]]), column("b", "Doing", [S[1]], 3), column("c", "Empty")], hideDoneAfterDays: 14 }),
    ).toEqual([]);
  });

  it("refuses every broken rule", () => {
    expect(codes({ columns: [], hideDoneAfterDays: null })).toEqual(["column-count"]);
    expect(
      codes({ columns: Array.from({ length: MAX_COLUMNS + 1 }, (_, i) => column(`c${i}`, `C${i}`)), hideDoneAfterDays: null }),
    ).toEqual(["column-count"]);
    expect(codes({ columns: [column("a", "  ")], hideDoneAfterDays: null })).toEqual(["column-name"]);
    expect(codes({ columns: [column("a", "x".repeat(41))], hideDoneAfterDays: null })).toEqual(["column-name"]);
    expect(codes({ columns: [column("a", "Line\nbreak")], hideDoneAfterDays: null })).toEqual(["column-name"]);
    expect(codes({ columns: [column("a", "Doing"), column("b", "doing")], hideDoneAfterDays: null })).toEqual([
      "duplicate-name",
    ]);
    expect(codes({ columns: [column("a", "A"), column("a", "B")], hideDoneAfterDays: null })).toEqual(["duplicate-id"]);
    expect(codes({ columns: [column("a", "A", [], 0)], hideDoneAfterDays: null })).toEqual(["limit"]);
    expect(codes({ columns: [column("a", "A", [], 1000)], hideDoneAfterDays: null })).toEqual(["limit"]);
    expect(codes({ columns: [column("a", "A", ["44444444-4444-4444-8444-444444444444"])], hideDoneAfterDays: null })).toEqual([
      "unknown-status",
    ]);
    expect(codes({ columns: [column("a", "A", [S[0]]), column("b", "B", [S[0]])], hideDoneAfterDays: null })).toEqual([
      "status-twice",
    ]);
    expect(codes({ columns: [column("a", "A")], hideDoneAfterDays: 0 })).toEqual(["days"]);
    expect(codes({ columns: [column("a", "A")], hideDoneAfterDays: 366 })).toEqual(["days"]);
  });

  it("allows limits and the Done cutoff on Kanban boards only (4.3, 4.7)", () => {
    expect(codes({ columns: [column("a", "A", [], 5)], hideDoneAfterDays: null }, "scrum")).toEqual(["limit"]);
    expect(codes({ columns: [column("a", "A")], hideDoneAfterDays: 14 }, "scrum")).toEqual(["days"]);
    expect(codes({ columns: [column("a", "A")], hideDoneAfterDays: null }, "scrum")).toEqual([]);
  });

  it("trims names", () => {
    expect(normalizeColumnName("  Ready ")).toBe("Ready");
    expect(normalizeColumnName("")).toBeNull();
  });
});

describe("columns from the workflow (D3, D4)", () => {
  it("starts with a column per status, in order", () => {
    expect(starterColumns([{ id: "a", name: "To do" }, { id: "b", name: "Done" }])).toEqual([
      { name: "To do", position: 0, statusIds: ["a"] },
      { name: "Done", position: 1, statusIds: ["b"] },
    ]);
  });

  it("places a new status's column after the last of its category", () => {
    const board = [["todo"], ["todo"], ["in_progress"], [], ["done"]] as const;
    expect(newColumnPosition(board, "todo")).toBe(2);
    expect(newColumnPosition(board, "in_progress")).toBe(3);
    expect(newColumnPosition(board, "done")).toBe(5);
    expect(newColumnPosition([["in_progress"]], "todo")).toBe(0);
    expect(newColumnPosition([["todo"]], "done")).toBe(1);
    expect(newColumnPosition([["todo", "done"], ["in_progress"]], "done")).toBe(1);
  });

  it("picks a free name", () => {
    expect(freeColumnName("Testing", ["Done"])).toBe("Testing");
    expect(freeColumnName("Done", ["done", "Done 2"])).toBe("Done 3");
    expect(freeColumnName("x".repeat(40), ["x".repeat(40)])).toBe(`${"x".repeat(38)} 2`);
  });
});

describe("choosing a drop's status (D11)", () => {
  const all = new Set<ProjectPermission>(["project.browse", "items.transition", "project.administer"]);
  const member = new Set<ProjectPermission>(["project.browse", "items.transition"]);
  const statuses = [{ id: "review" }, { id: "qa" }, { id: "done" }];

  it("offers statuses with a transition the person may make, in order, never their own", () => {
    const transitions = [
      { fromStatusId: "doing", toStatusId: "review", permission: null },
      { fromStatusId: null, toStatusId: "qa", permission: "project.administer" as const },
      { fromStatusId: "todo", toStatusId: "done", permission: null },
    ];
    expect(dropTargets(statuses, "doing", transitions, all).map((s) => s.id)).toEqual(["review", "qa"]);
    expect(dropTargets(statuses, "doing", transitions, member).map((s) => s.id)).toEqual(["review"]);
    expect(dropTargets(statuses, "review", transitions, all).map((s) => s.id)).toEqual(["qa"]);
    expect(dropTargets(statuses, "doing", transitions, new Set(["project.browse"]))).toEqual([]);
  });
});

describe("what a board shows (D17, D18)", () => {
  const now = new Date("2026-12-03T12:00:00Z");
  it("hides Done items past the cutoff only", () => {
    const old = new Date("2026-11-18T11:00:00Z");
    expect(hiddenAsOldDone("done", old, 14, now)).toBe(true);
    expect(hiddenAsOldDone("done", new Date("2026-11-20T00:00:00Z"), 14, now)).toBe(false);
    expect(hiddenAsOldDone("in_progress", old, 14, now)).toBe(false);
    expect(hiddenAsOldDone("done", old, null, now)).toBe(false);
  });

  it("marks a column over its limit, not at it", () => {
    expect(overLimit(3, 3)).toBe(false);
    expect(overLimit(4, 3)).toBe(true);
    expect(overLimit(400, null)).toBe(false);
  });

  it("reads lanes, filters and card counts from the address, falling back to the defaults", () => {
    expect(parseBoardView({})).toEqual({ lanes: "none", filters: [], saved: [], cards: CARDS_PER_COLUMN });
    expect(parseBoardView({ lanes: "assignee", filter: "recent,mine,bogus", cards: "200" })).toEqual({
      lanes: "assignee",
      filters: ["mine", "recent"],
      saved: [],
      cards: 200,
    });
    // Epic lanes since Phase 9 (D18).
    expect(parseBoardView({ lanes: "epic", filter: ["mine"], cards: "150" })).toEqual({
      lanes: "epic",
      filters: ["mine"],
      saved: [],
      cards: 200,
    });
    expect(parseBoardView({ lanes: "sprint" }).lanes).toBe("none");
    expect(parseBoardView({ cards: "9999" }).cards).toBe(MAX_CARDS_PER_COLUMN);
    expect(parseBoardView({ cards: "-1" }).cards).toBe(CARDS_PER_COLUMN);
    // Saved quick filters (Phase 14 D22): IDs only, no repeats, at most six.
    const ids = Array.from({ length: 8 }, (_, i) => `00000000-0000-4000-8000-00000000000${i}`);
    expect(parseBoardView({ saved: `${ids[0]},nonsense,${ids[0].toUpperCase()},${ids[1]}` }).saved).toEqual([ids[0], ids[1]]);
    expect(parseBoardView({ saved: ids.join(",") }).saved).toHaveLength(6);
  });
});

describe("the Kanban backlog setting (Phase 8 D17)", () => {
  it("needs a Kanban board with at least two columns", () => {
    const two = { columns: [column("a", "Queue", [S[0]]), column("b", "Doing", [S[1]])], hideDoneAfterDays: null };
    expect(codes({ ...two, backlogEnabled: true })).toEqual([]);
    expect(codes({ ...two, backlogEnabled: true }, "scrum")).toEqual(["backlog"]);
    expect(codes({ columns: [column("a", "Queue", [S[0]])], hideDoneAfterDays: null, backlogEnabled: true })).toEqual([
      "backlog",
    ]);
    expect(codes({ columns: [column("a", "Queue", [S[0]])], hideDoneAfterDays: null, backlogEnabled: false })).toEqual(
      [],
    );
  });
});
