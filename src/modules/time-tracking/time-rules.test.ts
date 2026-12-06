import { describe, expect, it } from "vitest";

import {
  describeTime,
  effectiveRemaining,
  formatDuration,
  MAX_MINUTES,
  mayCorrectLog,
  normalizeMinutes,
  normalizeWorkDate,
  normalizeWorkNote,
  originalEstimateOf,
  parseDuration,
  remainingAfterLog,
  timeSummary,
} from "./time-rules";

describe("durations (D13)", () => {
  it.each([
    ["3h", 180],
    ["45m", 45],
    ["1h 30m", 90],
    ["1h30m", 90],
    ["1.5h", 90],
    ["0.25h", 15],
    [" 2H ", 120],
    ["999h", MAX_MINUTES],
    ["90m", 90],
  ])("reads %j as %i minutes", (text, minutes) => {
    expect(parseDuration(text)).toBe(minutes);
  });

  it.each(["", "3", "h", "m", "1d", "1w", "30m 1h", "1h 1h", "1.33h", "1.5m", "-1h", "1000h", "59941m", "2 hours", "1h,30m", "0h", "0m"])(
    "refuses %j",
    (text) => {
      expect(parseDuration(text)).toBeNull();
    },
  );

  it("takes zero only when asked, for the remaining time", () => {
    expect(parseDuration("0m", { allowZero: true })).toBe(0);
    expect(parseDuration("0h", { allowZero: true })).toBe(0);
  });

  it.each([
    [0, "0m"],
    [45, "45m"],
    [60, "1h"],
    [90, "1h 30m"],
    [MAX_MINUTES, "999h"],
  ])("shows %i minutes as %j", (minutes, text) => {
    expect(formatDuration(minutes)).toBe(text);
    expect(parseDuration(text, { allowZero: true })).toBe(minutes);
  });

  it("keeps stored minutes whole and in range", () => {
    expect(normalizeMinutes(null)).toBeNull();
    expect(normalizeMinutes(0)).toBe(0);
    expect(normalizeMinutes(MAX_MINUTES)).toBe(MAX_MINUTES);
    for (const bad of [-1, MAX_MINUTES + 1, 1.5, Number.NaN, "60", undefined]) {
      expect(normalizeMinutes(bad)).toBeUndefined();
    }
  });
});

describe("work dates and notes (D14)", () => {
  const now = new Date("2026-12-05T23:30:00Z");

  it("takes real days from 2000 until today, with a day's slack for time zones ahead of UTC", () => {
    expect(normalizeWorkDate("2026-12-05", now)).toBe("2026-12-05");
    expect(normalizeWorkDate("2026-12-06", now)).toBe("2026-12-06");
    expect(normalizeWorkDate("2000-01-01", now)).toBe("2000-01-01");
  });

  it.each(["2026-12-07", "1999-12-31", "2026-02-30", "2026-13-01", "5 Dec", "", null, 20261205])("refuses %j", (value) => {
    expect(normalizeWorkDate(value, now)).toBeNull();
  });

  it("keeps notes as plain text up to 1,000 characters", () => {
    expect(normalizeWorkNote("  Fixed the build\r\nand tests  ")).toBe("Fixed the build\nand tests");
    expect(normalizeWorkNote("")).toBe("");
    expect(normalizeWorkNote("x".repeat(1000))).toHaveLength(1000);
    expect(normalizeWorkNote("x".repeat(1001))).toBeNull();
    expect(normalizeWorkNote("bell\u0007")).toBeNull();
    expect(normalizeWorkNote("tab\tok")).toBe("tab\tok");
    expect(normalizeWorkNote(5)).toBeNull();
  });
});

describe("estimates and remaining time (C2, D16 to D19)", () => {
  it("uses the estimate as the original estimate in an hours project, and its own field in a points project", () => {
    const item = { estimate: 2.5, originalEstimateMinutes: 600 };
    expect(originalEstimateOf("hours", item)).toBe(150);
    expect(originalEstimateOf("points", item)).toBe(600);
    expect(originalEstimateOf("hours", { estimate: null, originalEstimateMinutes: 600 })).toBeNull();
    expect(originalEstimateOf("points", { estimate: 3, originalEstimateMinutes: null })).toBeNull();
  });

  it("reads an empty remaining time as estimate less time spent, never below zero", () => {
    expect(effectiveRemaining(null, 480, 120)).toBe(360);
    expect(effectiveRemaining(null, 480, 600)).toBe(0);
    expect(effectiveRemaining(null, null, 120)).toBeNull();
    expect(effectiveRemaining(30, 480, 120)).toBe(30);
    expect(effectiveRemaining(0, null, 0)).toBe(0);
  });

  it("changes the stored remaining time as the person chose when logging", () => {
    expect(remainingAfterLog(300, { kind: "reduce" }, 120)).toBe(180);
    expect(remainingAfterLog(60, { kind: "reduce" }, 120)).toBe(0);
    // Empty stays empty: it already reads as the estimate less time spent.
    expect(remainingAfterLog(null, { kind: "reduce" }, 120)).toBeNull();
    expect(remainingAfterLog(300, { kind: "set", minutes: 45 }, 120)).toBe(45);
    expect(remainingAfterLog(null, { kind: "set", minutes: 0 }, 120)).toBe(0);
    expect(remainingAfterLog(300, { kind: "leave" }, 120)).toBe(300);
  });

  it("describes the time in words, with any overrun", () => {
    expect(describeTime(timeSummary(480, 360, 120))).toBe("6h logged, 2h remaining, 8h estimated");
    expect(describeTime(timeSummary(480, 600, null))).toBe(
      "10h logged, 0m remaining, 8h estimated; 2h over the estimate",
    );
    expect(describeTime(timeSummary(null, 0, null))).toBe("0m logged, no time remaining set, not estimated");
    expect(timeSummary(null, 600, null).over).toBe(0);
  });
});

describe("who may correct a log (C4, D15)", () => {
  it("lets its own person with log work, or a project admin", () => {
    const member = new Set(["project.browse", "items.log-work"] as const);
    const admin = new Set(["project.browse", "project.administer"] as const);
    const viewer = new Set(["project.browse"] as const);
    expect(mayCorrectLog(member, "me", "me")).toBe(true);
    expect(mayCorrectLog(member, "me", "them")).toBe(false);
    expect(mayCorrectLog(viewer, "me", "me")).toBe(false);
    expect(mayCorrectLog(admin, "me", "them")).toBe(true);
  });
});
