import { describe, expect, it } from "vitest";

import { formatEstimate, normalizeEstimate } from "@/modules/work-items/item-rules";

import {
  addDays,
  BACKLOG_ROWS,
  backlogSearch,
  daysBetween,
  defaultSprintName,
  isUnfinished,
  MAX_BACKLOG_ROWS,
  MAX_SPRINT_GOAL,
  MAX_SPRINT_NAME,
  mayPlanInto,
  normalizeSprintGoal,
  normalizeSprintName,
  parseBacklogView,
  sprintTimeLeft,
  sumEstimates,
  validSprintDates,
} from "./sprint-rules";

describe("sprint names and goals (D3)", () => {
  it("trims names of 1 to 80 characters on one line", () => {
    expect(normalizeSprintName("  WEB Sprint 1 ")).toBe("WEB Sprint 1");
    expect(normalizeSprintName("x".repeat(MAX_SPRINT_NAME))).toHaveLength(MAX_SPRINT_NAME);
    for (const bad of ["", "   ", "x".repeat(MAX_SPRINT_NAME + 1), "two\nlines", "tab\there"]) {
      expect(normalizeSprintName(bad)).toBeNull();
    }
  });

  it("allows an empty goal or plain text with line breaks up to 500 characters", () => {
    expect(normalizeSprintGoal("  ")).toBe("");
    expect(normalizeSprintGoal("Ship sign-in.\nThen tidy up.")).toBe("Ship sign-in.\nThen tidy up.");
    expect(normalizeSprintGoal("x".repeat(MAX_SPRINT_GOAL))).not.toBeNull();
    expect(normalizeSprintGoal("x".repeat(MAX_SPRINT_GOAL + 1))).toBeNull();
    expect(normalizeSprintGoal("bell\u0007")).toBeNull();
  });

  it("suggests the project's next sprint name", () => {
    expect(defaultSprintName("WEB", 4)).toBe("WEB Sprint 4");
  });
});

describe("sprint dates (D3, D5)", () => {
  it("counts days across months and years", () => {
    expect(addDays("2026-12-25", 14)).toBe("2027-01-08");
    expect(daysBetween("2026-12-25", "2027-01-08")).toBe(14);
    expect(daysBetween("2026-12-25", "2026-12-24")).toBe(-1);
  });

  it("needs both or neither, end on or after start, within a year", () => {
    expect(validSprintDates(null, null, false)).toBe(true);
    expect(validSprintDates(null, null, true)).toBe(false);
    expect(validSprintDates("2026-12-01", null, false)).toBe(false);
    expect(validSprintDates("2026-12-01", "2026-12-01", true)).toBe(true);
    expect(validSprintDates("2026-12-01", "2026-11-30", true)).toBe(false);
    expect(validSprintDates("2026-12-01", "2027-12-01", true)).toBe(true);
    expect(validSprintDates("2026-12-01", "2027-12-02", true)).toBe(false);
    expect(validSprintDates("2026-02-30", "2026-03-02", true)).toBe(false);
    expect(validSprintDates("tomorrow", "2026-03-02", true)).toBe(false);
  });

  it("says how long is left", () => {
    expect(sprintTimeLeft("2026-12-10", "2026-12-03")).toBe("7 days left");
    expect(sprintTimeLeft("2026-12-04", "2026-12-03")).toBe("1 day left");
    expect(sprintTimeLeft("2026-12-03", "2026-12-03")).toBe("Ends today");
    expect(sprintTimeLeft("2026-12-02", "2026-12-03")).toBe("Ended yesterday");
    expect(sprintTimeLeft("2026-11-30", "2026-12-03")).toBe("Ended 3 days ago");
    expect(sprintTimeLeft(null, "2026-12-03")).toBeNull();
  });
});

describe("planning and completing (D4, D6, D7)", () => {
  it("plans into planned and active sprints only, never deleted or completed ones", () => {
    expect(mayPlanInto("planned", false)).toBe(true);
    expect(mayPlanInto("active", false)).toBe(true);
    expect(mayPlanInto("completed", false)).toBe(false);
    expect(mayPlanInto("planned", true)).toBe(false);
  });

  it("leaves Done items in a completing sprint and moves the rest", () => {
    expect(isUnfinished("done")).toBe(false);
    expect(isUnfinished("todo")).toBe(true);
    expect(isUnfinished("in_progress")).toBe(true);
  });
});

describe("totals (D9, D11)", () => {
  it("adds estimates, counts missing ones apart, and keeps cents exact", () => {
    expect(sumEstimates([])).toEqual({ count: 0, estimate: 0, unestimated: 0 });
    expect(
      sumEstimates([{ estimate: 0.1 }, { estimate: 0.2 }, { estimate: null }, { estimate: 3 }, { estimate: 0 }]),
    ).toEqual({ count: 5, estimate: 3.3, unestimated: 1 });
  });
});

describe("estimates (5.5, D14)", () => {
  it("takes numbers and typed text from 0 to 9999.99 with at most two decimals", () => {
    expect(normalizeEstimate(null)).toBeNull();
    expect(normalizeEstimate("")).toBeNull();
    expect(normalizeEstimate(" 3 ")).toBe(3);
    expect(normalizeEstimate("0.5")).toBe(0.5);
    expect(normalizeEstimate(13)).toBe(13);
    expect(normalizeEstimate("9999.99")).toBe(9999.99);
    expect(normalizeEstimate(0)).toBe(0);
    for (const bad of ["-1", "10000", "1.234", "1e3", "abc", "1,5", Number.NaN, Infinity, true, {}, [1]]) {
      expect(normalizeEstimate(bad)).toBeUndefined();
    }
  });

  it("reads as points or hours", () => {
    expect(formatEstimate(1, "points")).toBe("1 point");
    expect(formatEstimate(2.5, "points")).toBe("2.5 points");
    expect(formatEstimate(0, "points")).toBe("0 points");
    expect(formatEstimate(1.25, "hours")).toBe("1.25 h");
  });
});

describe("the backlog's address and search (D12)", () => {
  it("falls back to the defaults for unknown values", () => {
    expect(parseBacklogView({})).toEqual({ filters: [], saved: [], text: "", rows: BACKLOG_ROWS });
    expect(parseBacklogView({ filter: "mine,nonsense,recent", q: "  login  ", rows: "250" })).toEqual({
      filters: ["mine", "recent"],
      saved: [],
      text: "login",
      rows: 300,
    });
    expect(parseBacklogView({ rows: "99999" }).rows).toBe(BACKLOG_ROWS);
    expect(parseBacklogView({ rows: "5000" }).rows).toBe(MAX_BACKLOG_ROWS);
    expect(parseBacklogView({ q: "x".repeat(300) }).text).toHaveLength(100);
    // The epic filter (Phase 9 D19): a number, or items without an epic.
    expect(parseBacklogView({ epic: "12" }).epic).toBe(12);
    expect(parseBacklogView({ epic: "none" }).epic).toBe("none");
    expect(parseBacklogView({ epic: "WEB-12" })).not.toHaveProperty("epic");
    expect(parseBacklogView({ epic: "0" })).not.toHaveProperty("epic");
  });

  it("matches a number, a key or words, with like wildcards escaped", () => {
    expect(backlogSearch("  ", "WEB")).toBeNull();
    expect(backlogSearch("12", "WEB")).toEqual({ number: 12, pattern: "%12%" });
    expect(backlogSearch("web-12", "WEB")).toEqual({ number: 12, pattern: "%web-12%" });
    expect(backlogSearch("APP-12", "WEB")).toEqual({ number: null, pattern: "%app-12%" });
    expect(backlogSearch("50%_off\\", "WEB")).toEqual({ number: null, pattern: String.raw`%50\%\_off\\%` });
  });
});
