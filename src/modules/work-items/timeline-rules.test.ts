import { describe, expect, it } from "vitest";

import {
  addDays,
  barShape,
  clashes,
  DAY_WIDTH,
  dayFromNumber,
  dayNumber,
  draggedDates,
  MAX_OPEN_EPICS,
  parseTimelineView,
  scaleMarks,
  snapToDays,
  timelineRange,
} from "./timeline-rules";

describe("timeline address (Phase 9 D14)", () => {
  it("defaults to months, nothing open and done epics hidden", () => {
    expect(parseTimelineView({})).toEqual({ zoom: "months", open: [], showDone: false });
  });

  it("reads a zoom, open epic numbers and done", () => {
    expect(parseTimelineView({ zoom: "weeks", open: "3,1,3", done: "show" })).toEqual({
      zoom: "weeks",
      open: [3, 1],
      showDone: true,
    });
  });

  it("drops unknown zooms and bad numbers, and caps the open epics", () => {
    expect(parseTimelineView({ zoom: "years", open: "0,-1,x,07,5", done: "yes" })).toEqual({
      zoom: "months",
      open: [5],
      showDone: false,
    });
    expect(parseTimelineView({ zoom: ["weeks"], open: ["1"] })).toEqual({ zoom: "months", open: [], showDone: false });
    const many = Array.from({ length: 30 }, (_, index) => index + 1).join(",");
    expect(parseTimelineView({ open: many }).open).toHaveLength(MAX_OPEN_EPICS);
  });
});

describe("days", () => {
  it("counts days in UTC and back", () => {
    expect(dayNumber("1970-01-01")).toBe(0);
    expect(dayFromNumber(dayNumber("2027-03-14"))).toBe("2027-03-14");
    expect(addDays("2027-02-27", 2)).toBe("2027-03-01");
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(addDays("2027-01-01", -1)).toBe("2026-12-31");
  });

  it("spans whole months around every date and today, at least 180 days", () => {
    expect(timelineRange([], "2027-03-14")).toEqual({ start: "2027-02-01", end: "2027-07-31" });
    const range = timelineRange(["2026-11-20", null, "2028-01-05"], "2027-03-14");
    expect(range).toEqual({ start: "2026-10-01", end: "2028-02-29" });
    expect(dayNumber(range.end) - dayNumber(range.start)).toBeGreaterThanOrEqual(180);
  });
});

describe("bars and markers (6.3, D14)", () => {
  const start = "2027-01-01";

  it("draws a bar over whole days from start through due", () => {
    expect(barShape({ startDate: "2027-01-03", dueDate: "2027-01-05" }, start, 8)).toEqual({
      kind: "bar",
      left: 16,
      width: 24,
    });
    expect(barShape({ startDate: start, dueDate: start }, start, DAY_WIDTH.weeks)).toEqual({
      kind: "bar",
      left: 0,
      width: 28,
    });
  });

  it("marks the middle of the day for one date, and nothing for none", () => {
    expect(barShape({ startDate: null, dueDate: "2027-01-02" }, start, 8)).toEqual({
      kind: "marker",
      left: 12,
      day: "2027-01-02",
    });
    expect(barShape({ startDate: "2027-01-02", dueDate: null }, start, 3)).toEqual({
      kind: "marker",
      left: 4.5,
      day: "2027-01-02",
    });
    expect(barShape({ startDate: null, dueDate: null }, start, 8)).toEqual({ kind: "none" });
  });
});

describe("dragging dates (6.3, D15)", () => {
  const dates = { startDate: "2027-01-10", dueDate: "2027-01-20" };

  it("moves both dates together", () => {
    expect(draggedDates(dates, "move", 5)).toEqual({ startDate: "2027-01-15", dueDate: "2027-01-25" });
    expect(draggedDates(dates, "move", -10)).toEqual({ startDate: "2026-12-31", dueDate: "2027-01-10" });
  });

  it("changes one end and stops at the other", () => {
    expect(draggedDates(dates, "start", 3)).toEqual({ startDate: "2027-01-13", dueDate: "2027-01-20" });
    expect(draggedDates(dates, "start", 30)).toEqual({ startDate: "2027-01-20", dueDate: "2027-01-20" });
    expect(draggedDates(dates, "end", -2)).toEqual({ startDate: "2027-01-10", dueDate: "2027-01-18" });
    expect(draggedDates(dates, "end", -30)).toEqual({ startDate: "2027-01-10", dueDate: "2027-01-10" });
  });

  it("snaps a pointer's movement to whole days", () => {
    expect(snapToDays(0, 8)).toBe(0);
    expect(snapToDays(3, 8)).toBe(0);
    expect(snapToDays(5, 8)).toBe(1);
    expect(snapToDays(-13, 8)).toBe(-2);
    expect(snapToDays(85, 28)).toBe(3);
  });
});

describe("dependency clashes (6.4, D16)", () => {
  it("clashes when the blocked item starts on or before its blocker ends", () => {
    const blocker = { startDate: "2027-01-01", dueDate: "2027-01-10" };
    expect(clashes(blocker, { startDate: "2027-01-11", dueDate: "2027-01-20" })).toBe(false);
    expect(clashes(blocker, { startDate: "2027-01-10", dueDate: "2027-01-20" })).toBe(true);
    expect(clashes(blocker, { startDate: "2027-01-05", dueDate: null })).toBe(true);
  });

  it("uses an item's one date for both ends, and never clashes without dates", () => {
    expect(clashes({ startDate: null, dueDate: "2027-01-10" }, { startDate: null, dueDate: "2027-01-09" })).toBe(true);
    expect(clashes({ startDate: "2027-01-10", dueDate: null }, { startDate: "2027-01-11", dueDate: null })).toBe(false);
    expect(clashes({ startDate: null, dueDate: null }, { startDate: "2027-01-01", dueDate: null })).toBe(false);
    expect(clashes({ startDate: "2027-01-01", dueDate: null }, { startDate: null, dueDate: null })).toBe(false);
  });
});

describe("scale (6.3, D14)", () => {
  it("labels months by name and year, clipped to the range", () => {
    const marks = scaleMarks({ start: "2027-01-01", end: "2027-03-31" }, "months");
    expect(marks.map((mark) => mark.label)).toEqual(["Jan 2027", "Feb 2027", "Mar 2027"]);
    expect(marks[0]).toEqual({ label: "Jan 2027", left: 0, width: 31 * DAY_WIDTH.months });
    expect(marks[1].left).toBe(31 * DAY_WIDTH.months);
  });

  it("starts weeks on Mondays, clipping the first", () => {
    // 2027-01-01 is a Friday; the first whole week starts Monday 4 January.
    const marks = scaleMarks({ start: "2027-01-01", end: "2027-01-17" }, "weeks");
    expect(marks.map((mark) => mark.label)).toEqual(["Dec 28", "Jan 4", "Jan 11"]);
    expect(marks[0]).toEqual({ label: "Dec 28", left: 0, width: 3 * DAY_WIDTH.weeks });
    expect(marks[1].left).toBe(3 * DAY_WIDTH.weeks);
  });

  it("groups quarters", () => {
    const marks = scaleMarks({ start: "2027-02-01", end: "2027-07-31" }, "quarters");
    expect(marks.map((mark) => mark.label)).toEqual(["Q1 2027", "Q2 2027", "Q3 2027"]);
    expect(marks[0].left).toBe(0);
    expect(marks[0].width).toBe((28 + 31) * DAY_WIDTH.quarters);
  });
});
