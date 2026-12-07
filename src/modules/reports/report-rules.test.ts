import { describe, expect, it } from "vitest";

import {
  addDays,
  buckets,
  burndown,
  controlChart,
  createdVsResolved,
  cumulative,
  cumulativeFlow,
  dayStart,
  daysBetween,
  foldSlices,
  localDay,
  parseRange,
  replay,
  sprintReport,
  velocity,
  weekStart,
  type Change,
  type ReportItem,
  type SprintInfo,
  type StatusCategory,
} from "./report-rules";

const at = (text: string) => Date.parse(text);
const UTC = "UTC";
const categories = new Map<string, StatusCategory>([
  ["todo", "todo"],
  ["doing", "in_progress"],
  ["review", "in_progress"],
  ["done", "done"],
  ["removed-done", "done"],
]);

function item(id: string, overrides: Partial<ReportItem> = {}): ReportItem {
  return {
    id,
    createdAt: at("2026-11-01T09:00:00Z"),
    statusId: "todo",
    sprintId: null,
    estimate: null,
    typeId: "task",
    ...overrides,
  };
}
const change = (itemId: string, field: Change["field"], from: unknown, to: unknown, when: string): Change => ({
  itemId,
  field,
  from,
  to,
  at: at(when),
});

describe("days in a time zone (D4)", () => {
  it("finds the local day and the instant it starts", () => {
    expect(localDay(at("2026-12-01T04:00:00Z"), "America/New_York")).toBe("2026-11-30");
    expect(new Date(dayStart("2026-12-01", "America/New_York")).toISOString()).toBe("2026-12-01T05:00:00.000Z");
    expect(new Date(dayStart("2026-12-01", "Asia/Kolkata")).toISOString()).toBe("2026-11-30T18:30:00.000Z");
  });

  it("handles a daylight-saving change, where a day is 23 or 25 hours", () => {
    const spring = dayStart("2026-03-09", "America/New_York") - dayStart("2026-03-08", "America/New_York");
    const autumn = dayStart("2026-11-02", "America/New_York") - dayStart("2026-11-01", "America/New_York");
    expect(spring / 3_600_000).toBe(23);
    expect(autumn / 3_600_000).toBe(25);
  });

  it("lists days and weeks", () => {
    expect(daysBetween("2026-12-30", "2027-01-02")).toEqual(["2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02"]);
    expect(daysBetween("2026-12-02", "2026-12-01")).toEqual([]);
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(weekStart("2026-12-06")).toBe("2026-11-30");
    expect(weekStart("2026-11-30")).toBe("2026-11-30");
  });

  it("groups by day up to 90 days and by week after", () => {
    expect(buckets("2026-01-01", "2026-03-31", UTC)).toHaveLength(90);
    const weeks = buckets("2026-01-01", "2026-04-30", UTC);
    expect(weeks[0]).toMatchObject({ label: "2025-12-29", first: "2026-01-01", last: "2026-01-04" });
    expect(weeks.every((week, index) => index === 0 || week.label === weekStart(week.label))).toBe(true);
  });

  it("reads a range from the address, 30 days by default and never over 365 (D27)", () => {
    expect(parseRange({}, "2026-12-06")).toEqual({ from: "2026-11-07", to: "2026-12-06" });
    expect(parseRange({ from: "2026-12-01", to: "2026-12-03" }, "2026-12-06")).toEqual({ from: "2026-12-01", to: "2026-12-03" });
    expect(parseRange({ from: "2026-02-30" }, "2026-12-06")).toEqual({ from: "2026-11-07", to: "2026-12-06" });
    expect(parseRange({ from: "2026-12-05", to: "2026-12-01" }, "2026-12-06")).toBeNull();
    expect(parseRange({ from: "2025-01-01", to: "2026-12-01" }, "2026-12-06")).toBeNull();
    expect(parseRange({ from: "2025-12-02", to: "2026-12-01" }, "2026-12-06")).not.toBeNull();
  });
});

describe("replaying history", () => {
  it("reads a value before the first change from that change, and the current one without changes", () => {
    const histories = replay(
      [item("a", { statusId: "done" }), item("b", { statusId: "doing" })],
      [
        change("a", "status", "todo", "doing", "2026-11-02T00:00:00Z"),
        change("a", "status", "doing", "done", "2026-11-03T00:00:00Z"),
      ],
    );
    const a = histories.get("a")!;
    expect(a.status.at(at("2026-11-01T12:00:00Z"))).toBe("todo");
    expect(a.status.at(at("2026-11-02T00:00:00Z"))).toBe("doing");
    expect(a.status.at(at("2026-11-04T00:00:00Z"))).toBe("done");
    expect(histories.get("b")!.status.at(0)).toBe("doing");
  });
});

const sprint: SprintInfo = {
  id: "s1",
  name: "Sprint 1",
  startedAt: at("2026-12-01T09:00:00Z"),
  completedAt: at("2026-12-05T17:00:00Z"),
  startDate: "2026-12-01",
  endDate: "2026-12-05",
};

/**
 * A sprint of four items: A (3) done on day 2, B (5) re-estimated to 8 on day 2 and moved out at
 * completion, C (2) added on day 3 and done on day 4, D (1) removed on day 3, and E never in it.
 */
function sprintFixture() {
  const items = [
    item("A", { statusId: "done", sprintId: "s1", estimate: 3 }),
    item("B", { statusId: "doing", sprintId: null, estimate: 8 }),
    item("C", { statusId: "done", sprintId: "s1", estimate: 2 }),
    item("D", { statusId: "todo", sprintId: null, estimate: 1 }),
    item("E", { statusId: "todo", sprintId: null, estimate: 13 }),
  ];
  const changes = [
    change("A", "sprint", null, "s1", "2026-11-30T10:00:00Z"),
    change("A", "estimate", null, 3, "2026-11-01T09:00:00Z"),
    change("A", "status", "todo", "doing", "2026-12-01T10:00:00Z"),
    change("A", "status", "doing", "done", "2026-12-02T12:00:00Z"),
    change("B", "sprint", null, "s1", "2026-11-30T10:00:00Z"),
    change("B", "estimate", 5, 8, "2026-12-02T15:00:00Z"),
    change("B", "status", "todo", "doing", "2026-12-03T10:00:00Z"),
    change("B", "sprint", "s1", null, "2026-12-05T17:00:00Z"),
    change("C", "sprint", null, "s1", "2026-12-03T09:00:00Z"),
    change("C", "status", "todo", "done", "2026-12-04T09:00:00Z"),
    change("D", "sprint", null, "s1", "2026-11-30T10:00:00Z"),
    change("D", "sprint", "s1", null, "2026-12-03T11:00:00Z"),
  ];
  return replay(items, changes);
}

describe("sprint burndown (D7)", () => {
  it("measures remaining work by estimate each day, with scope changes marked", () => {
    const result = burndown({
      sprint,
      histories: sprintFixture(),
      categories,
      unit: "estimate",
      timeZone: UTC,
      now: at("2026-12-10T00:00:00Z"),
    });
    expect(result.start).toEqual({ scope: 9, remaining: 9 });
    expect(result.guide).toEqual({ from: "2026-12-01", to: "2026-12-05", value: 9 });
    expect(result.points.map((point) => point.remaining)).toEqual([9, 9, 10, 8, 8]);
    expect(result.points.map((point) => point.scope)).toEqual([9, 12, 13, 13, 13]);
    expect(result.changes.map((c) => [c.itemId, c.kind, c.amount, c.day])).toEqual([
      ["C", "added", 2, "2026-12-03"],
      ["D", "removed", 1, "2026-12-03"],
    ]);
    expect(result.missingEstimates).toBe(0);
  });

  it("counts items instead, and stops at today for an active sprint", () => {
    const active = { ...sprint, completedAt: null };
    const result = burndown({
      sprint: active,
      histories: sprintFixture(),
      categories,
      unit: "count",
      timeZone: UTC,
      now: at("2026-12-03T12:00:00Z"),
    });
    expect(result.start).toEqual({ scope: 3, remaining: 3 });
    expect(result.points.map((point) => point.remaining)).toEqual([3, 2, 2, null, null]);
  });

  it("counts an item without an estimate as 0 and reports it", () => {
    const histories = replay(
      [item("X", { sprintId: "s1" })],
      [change("X", "sprint", null, "s1", "2026-11-30T00:00:00Z")],
    );
    const result = burndown({ sprint, histories, categories, unit: "estimate", timeZone: UTC, now: at("2026-12-10T00:00:00Z") });
    expect(result.start.remaining).toBe(0);
    expect(result.missingEstimates).toBe(1);
  });
});

describe("velocity (D8)", () => {
  it("compares what was committed at the start with what was done by completion", () => {
    const result = velocity({ sprints: [sprint], histories: sprintFixture(), categories, unit: "estimate" });
    expect(result.rows).toEqual([{ sprintId: "s1", name: "Sprint 1", committed: 9, completed: 5 }]);
    expect(result.average).toBe(5);
    expect(velocity({ sprints: [], histories: sprintFixture(), categories, unit: "count" }).average).toBeNull();
  });
});

describe("sprint report (D9)", () => {
  it("sorts the sprint's items into completed, not completed and removed, marking those added", () => {
    const result = sprintReport({ sprint, histories: sprintFixture(), categories, now: at("2026-12-10T00:00:00Z") });
    expect(result.completed).toEqual([
      { itemId: "A", added: false, estimate: 3 },
      { itemId: "C", added: true, estimate: 2 },
    ]);
    expect(result.notCompleted).toEqual([{ itemId: "B", added: false, estimate: 8 }]);
    expect(result.removed).toEqual([{ itemId: "D", added: false, estimate: 1 }]);
  });
});

describe("cumulative flow (D10)", () => {
  const statuses = [
    { id: "todo", name: "To do", category: "todo" as const, position: 0 },
    { id: "doing", name: "Doing", category: "in_progress" as const, position: 1 },
    { id: "done", name: "Done", category: "done" as const, position: 2 },
  ];

  it("counts items per status at the end of each day, leaving out items not yet created", () => {
    const histories = replay(
      [item("a", { statusId: "done" }), item("b", { createdAt: at("2026-12-02T10:00:00Z") })],
      [
        change("a", "status", "todo", "doing", "2026-12-01T10:00:00Z"),
        change("a", "status", "doing", "done", "2026-12-02T10:00:00Z"),
      ],
    );
    const flow = cumulativeFlow({
      histories,
      statuses,
      days: ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03"],
      timeZone: UTC,
      now: at("2026-12-02T23:00:00Z"),
    });
    expect(flow.byCategory).toBe(false);
    expect(flow.bands.map((band) => band.label)).toEqual(["To do", "Doing", "Done"]);
    expect(flow.points).toEqual([
      { day: "2026-11-30", counts: { todo: 1, doing: 0, done: 0 } },
      { day: "2026-12-01", counts: { todo: 0, doing: 1, done: 0 } },
      { day: "2026-12-02", counts: { todo: 1, doing: 0, done: 1 } },
    ]);
  });

  it("shows categories when there are more statuses than colors", () => {
    const many = Array.from({ length: 9 }, (_, index) => ({
      id: index === 8 ? "done" : `s${index}`,
      name: `S${index}`,
      category: (index === 8 ? "done" : "todo") as StatusCategory,
      position: index,
    }));
    const flow = cumulativeFlow({
      histories: replay([item("a", { statusId: "done" })], []),
      statuses: many,
      days: ["2026-12-01"],
      timeZone: UTC,
      now: at("2026-12-05T00:00:00Z"),
    });
    expect(flow.byCategory).toBe(true);
    expect(flow.points[0].counts).toEqual({ todo: 0, in_progress: 0, done: 1 });
  });

  it("counts a status the workflow move job moved, under its new status", () => {
    const histories = replay(
      [item("a", { statusId: "todo" })],
      [change("a", "status", "removed-done", "todo", "2026-12-02T00:00:00Z")],
    );
    const flow = cumulativeFlow({
      histories,
      statuses: [...statuses, { id: "removed-done", name: "Old", category: "done", position: 3 }],
      days: ["2026-12-01", "2026-12-02"],
      timeZone: UTC,
      now: at("2026-12-05T00:00:00Z"),
    });
    expect(flow.points.map((point) => [point.counts["removed-done"], point.counts.todo])).toEqual([
      [1, 0],
      [0, 1],
    ]);
  });
});

describe("created vs resolved (D11)", () => {
  it("counts creations and each entry into Done, again after reopening", () => {
    const histories = replay(
      [item("a", { statusId: "done", createdAt: at("2026-12-01T10:00:00Z") }), item("b", { createdAt: at("2026-12-02T10:00:00Z") })],
      [
        change("a", "status", "todo", "done", "2026-12-01T12:00:00Z"),
        change("a", "status", "done", "todo", "2026-12-02T12:00:00Z"),
        change("a", "status", "todo", "done", "2026-12-03T12:00:00Z"),
        change("a", "status", "done", "removed-done", "2026-12-03T13:00:00Z"),
      ],
    );
    const rows = createdVsResolved({ histories, categories, buckets: buckets("2026-12-01", "2026-12-03", UTC) });
    expect(rows).toEqual([
      { label: "2026-12-01", created: 1, resolved: 1 },
      { label: "2026-12-02", created: 1, resolved: 0 },
      { label: "2026-12-03", created: 0, resolved: 1 },
    ]);
    expect(cumulative(rows).map((row) => [row.created, row.resolved])).toEqual([
      [1, 1],
      [2, 1],
      [2, 2],
    ]);
  });
});

describe("control chart (D12)", () => {
  it("measures from first entering In progress to last entering Done, leaving out items that skipped it", () => {
    const histories = replay(
      [
        item("a", { statusId: "done" }),
        item("b", { statusId: "done" }),
        item("c", { statusId: "done", createdAt: at("2026-12-01T00:00:00Z") }),
        item("d", { statusId: "done" }),
      ],
      [
        change("a", "status", "todo", "doing", "2026-12-01T00:00:00Z"),
        change("a", "status", "doing", "done", "2026-12-02T00:00:00Z"),
        change("a", "status", "done", "review", "2026-12-02T12:00:00Z"),
        change("a", "status", "review", "done", "2026-12-04T12:00:00Z"),
        change("b", "status", "todo", "done", "2026-12-03T00:00:00Z"),
        change("c", "status", "doing", "done", "2026-12-03T00:00:00Z"),
        change("d", "status", "todo", "doing", "2026-11-01T00:00:00Z"),
        change("d", "status", "doing", "done", "2026-11-02T00:00:00Z"),
      ],
    );
    const result = controlChart({ histories, categories, from: at("2026-12-01T00:00:00Z"), to: at("2026-12-08T00:00:00Z") });
    expect(result.points.map((point) => [point.itemId, point.days, point.rolling])).toEqual([
      ["c", 2, 2],
      ["a", 3.5, 2.8],
    ]);
    expect(result.skipped).toBe(1);
    expect(result.average).toBe(2.8);
    expect(result.median).toBe(2.8);
  });

  it("has no average or median without points", () => {
    expect(controlChart({ histories: new Map(), categories, from: 0, to: 1 })).toEqual({
      points: [],
      skipped: 0,
      average: null,
      median: null,
    });
  });
});

describe("folding slices (D20)", () => {
  it("keeps the largest and folds the rest into Other", () => {
    const slices = ["a", "b", "c", "d"].map((key, index) => ({ key, label: key.toUpperCase(), count: index + 1 }));
    expect(foldSlices(slices, 2)).toEqual([
      { key: "d", label: "D", count: 4 },
      { key: "c", label: "C", count: 3 },
      { key: "other", label: "Other", count: 3, other: true },
    ]);
    expect(foldSlices(slices, 6)).toHaveLength(4);
  });
});
