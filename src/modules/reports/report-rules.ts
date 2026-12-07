/**
 * Report calculations (14.1, Phase 16 D6 to D13, D25): pure functions over items and their history,
 * already limited to items the reader can view now (C1). Statuses are read by their category as it
 * is set now (C2). Instants are milliseconds; days are `YYYY-MM-DD` in the organization's time zone (D4).
 */

export type StatusCategory = "todo" | "in_progress" | "done";
export type ReportUnit = "estimate" | "count";

/** A field change that reports replay. `status-moved` (the workflow move job) counts as `status`. */
export type Change = {
  itemId: string;
  field: "status" | "sprint" | "estimate";
  from: unknown;
  to: unknown;
  at: number;
};

export type ReportItem = {
  id: string;
  createdAt: number;
  statusId: string;
  sprintId: string | null;
  estimate: number | null;
  typeId: string;
};

export type SprintInfo = {
  id: string;
  name: string;
  startedAt: number;
  completedAt: number | null;
  startDate: string;
  endDate: string;
};

const DAY_MS = 86_400_000;
/** D10, D27. */
export const MAX_RANGE_DAYS = 365;
export const DEFAULT_RANGE_DAYS = 30;
/** D4: longer ranges group by week. */
export const WEEKLY_AFTER_DAYS = 90;
/** D8. */
export const VELOCITY_SPRINTS = 7;
/** D10: more statuses than chart colors show as categories. */
export const MAX_FLOW_BANDS = 8;
/** D12. */
export const ROLLING_WINDOW = 5;

export const CATEGORY_LABELS: Record<StatusCategory, string> = {
  todo: "To do",
  in_progress: "In progress",
  done: "Done",
};

// ---------------------------------------------------------------------------------------------
// Days in a time zone

function partsAt(instant: number, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(instant));
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  return { year: get("year"), month: get("month"), day: get("day"), hour: get("hour"), minute: get("minute"), second: get("second") };
}

/** The local day of an instant. */
export function localDay(instant: number, timeZone: string): string {
  const { year, month, day } = partsAt(instant, timeZone);
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function offsetAt(instant: number, timeZone: string): number {
  const p = partsAt(instant, timeZone);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(instant / 1000) * 1000;
}

/** The instant a local day starts, across daylight-saving changes. */
export function dayStart(day: string, timeZone: string): number {
  const midnight = Date.parse(`${day}T00:00:00Z`);
  const first = midnight - offsetAt(midnight, timeZone);
  const second = midnight - offsetAt(first, timeZone);
  return second;
}

export function addDays(day: string, count: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + count * DAY_MS).toISOString().slice(0, 10);
}

/** Days from one to another, both included. Empty when they are the wrong way round. */
export function daysBetween(from: string, to: string): string[] {
  const days: string[] = [];
  for (let day = from; day <= to && days.length <= MAX_RANGE_DAYS * 2; day = addDays(day, 1)) days.push(day);
  return days;
}

/** The Monday of a day's week (D4). */
export function weekStart(day: string): string {
  const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
  return addDays(day, -((weekday + 6) % 7));
}

export type Bucket = { label: string; first: string; last: string; start: number; end: number };

/** Days, or weeks from Monday after 90 days (D4), each with the instants it covers. */
export function buckets(from: string, to: string, timeZone: string): Bucket[] {
  const days = daysBetween(from, to);
  const weekly = days.length > WEEKLY_AFTER_DAYS;
  const groups = new Map<string, string[]>();
  for (const day of days) {
    const key = weekly ? weekStart(day) : day;
    groups.set(key, [...(groups.get(key) ?? []), day]);
  }
  return [...groups.entries()].map(([label, list]) => ({
    label,
    first: list[0],
    last: list[list.length - 1],
    start: dayStart(list[0], timeZone),
    end: dayStart(addDays(list[list.length - 1], 1), timeZone),
  }));
}

/** A range from the address: last 30 days by default, never longer than 365 (D10, D27). */
export function parseRange(
  input: { from?: string | null; to?: string | null },
  today: string,
): { from: string; to: string } | null {
  const valid = (value: string | null | undefined) =>
    typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`))
      ? new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value
      : false;
  const to = valid(input.to) ? input.to! : today;
  const from = valid(input.from) ? input.from! : addDays(to, -(DEFAULT_RANGE_DAYS - 1));
  if (from > to) return null;
  if (daysBetween(from, to).length > MAX_RANGE_DAYS) return null;
  return { from, to };
}

// ---------------------------------------------------------------------------------------------
// Replaying history

/** One field's values over time: the last change at or before an instant, else the first's `from`. */
class Timeline<T> {
  constructor(
    private readonly changes: { at: number; from: T; to: T }[],
    private readonly current: T,
  ) {}

  at(instant: number): T {
    let value: T | undefined;
    for (const change of this.changes) {
      if (change.at <= instant) value = change.to;
      else break;
    }
    if (value !== undefined) return value;
    return this.changes.length > 0 ? this.changes[0].from : this.current;
  }

  /** Changes in time order. */
  get list(): readonly { at: number; from: T; to: T }[] {
    return this.changes;
  }
}

const asId = (value: unknown): string | null => (typeof value === "string" ? value : null);
const asNumber = (value: unknown): number | null => {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};

export type ItemHistory = {
  item: ReportItem;
  status: Timeline<string | null>;
  sprint: Timeline<string | null>;
  estimate: Timeline<number | null>;
};

/** Each item's status, sprint and estimate over time, from its changes. */
export function replay(items: readonly ReportItem[], changes: readonly Change[]): Map<string, ItemHistory> {
  const byItem = new Map<string, Change[]>();
  for (const change of changes) byItem.set(change.itemId, [...(byItem.get(change.itemId) ?? []), change]);
  const result = new Map<string, ItemHistory>();
  for (const item of items) {
    const own = (byItem.get(item.id) ?? []).slice().sort((a, b) => a.at - b.at);
    const of = (field: Change["field"]) => own.filter((change) => change.field === field);
    result.set(item.id, {
      item,
      status: new Timeline(
        of("status").map((c) => ({ at: c.at, from: asId(c.from), to: asId(c.to) })),
        item.statusId,
      ),
      sprint: new Timeline(
        of("sprint").map((c) => ({ at: c.at, from: asId(c.from), to: asId(c.to) })),
        item.sprintId,
      ),
      estimate: new Timeline(
        of("estimate").map((c) => ({ at: c.at, from: asNumber(c.from), to: asNumber(c.to) })),
        item.estimate,
      ),
    });
  }
  return result;
}

type Categories = ReadonlyMap<string, StatusCategory>;
const categoryOf = (categories: Categories, statusId: string | null): StatusCategory | null =>
  statusId === null ? null : (categories.get(statusId) ?? null);

const round = (value: number) => Math.round(value * 100) / 100;

function weight(history: ItemHistory, at: number, unit: ReportUnit): number {
  return unit === "count" ? 1 : (history.estimate.at(at) ?? 0);
}

/** The items in a sprint at an instant: created by then and in it then. */
function scopeAt(histories: Iterable<ItemHistory>, sprintId: string, at: number): ItemHistory[] {
  return [...histories].filter((history) => history.item.createdAt <= at && history.sprint.at(at) === sprintId);
}

function sprintEnd(sprint: SprintInfo, now: number): number {
  // Completion moves unfinished items in the same instant; the sprint is measured just before it.
  return sprint.completedAt !== null ? sprint.completedAt - 1 : now;
}

// ---------------------------------------------------------------------------------------------
// Sprint burndown (D7)

export type BurndownPoint = { day: string; remaining: number | null; scope: number | null };
export type ScopeChange = { itemId: string; at: number; day: string; kind: "added" | "removed"; amount: number };

export type Burndown = {
  /** Remaining at the start instant, then at the end of each day, or now for today. */
  start: { remaining: number; scope: number };
  points: BurndownPoint[];
  /** From the start's remaining work to zero on the last planned day. */
  guide: { from: string; to: string; value: number };
  changes: ScopeChange[];
  /** Viewable items in the sprint at its end without an estimate (D6). */
  missingEstimates: number;
  unit: ReportUnit;
};

export function burndown(input: {
  sprint: SprintInfo;
  histories: ReadonlyMap<string, ItemHistory>;
  categories: Categories;
  unit: ReportUnit;
  timeZone: string;
  now: number;
}): Burndown {
  const { sprint, histories, categories, unit, timeZone, now } = input;
  const start = sprint.startedAt;
  const end = sprintEnd(sprint, now);
  const all = [...histories.values()];
  const measure = (at: number) => {
    const scope = scopeAt(all, sprint.id, at);
    let total = 0;
    let remaining = 0;
    for (const history of scope) {
      const amount = weight(history, at, unit);
      total += amount;
      if (categoryOf(categories, history.status.at(at)) !== "done") remaining += amount;
    }
    return { scope: round(total), remaining: round(remaining) };
  };

  const lastDay = [sprint.endDate, localDay(end, timeZone)].sort().at(-1)!;
  const points = daysBetween(sprint.startDate, lastDay).map((day): BurndownPoint => {
    const dayEnd = dayStart(addDays(day, 1), timeZone) - 1;
    if (dayStart(day, timeZone) > end || dayEnd < start) return { day, remaining: null, scope: null };
    return { day, ...measure(Math.min(dayEnd, end)) };
  });

  const changes: ScopeChange[] = [];
  for (const history of all) {
    for (const change of history.sprint.list) {
      if (change.at <= start || change.at > end) continue;
      const kind = change.to === sprint.id ? "added" : change.from === sprint.id ? "removed" : null;
      if (!kind) continue;
      changes.push({
        itemId: history.item.id,
        at: change.at,
        day: localDay(change.at, timeZone),
        kind,
        amount: weight(history, change.at, unit),
      });
    }
  }
  changes.sort((a, b) => a.at - b.at);

  const startMeasure = measure(start);
  return {
    start: startMeasure,
    points,
    guide: { from: sprint.startDate, to: sprint.endDate, value: startMeasure.remaining },
    changes,
    missingEstimates: scopeAt(all, sprint.id, end).filter((history) => history.estimate.at(end) === null).length,
    unit,
  };
}

// ---------------------------------------------------------------------------------------------
// Velocity (D8)

export type VelocityRow = { sprintId: string; name: string; committed: number; completed: number };

export function velocity(input: {
  sprints: readonly SprintInfo[];
  histories: ReadonlyMap<string, ItemHistory>;
  categories: Categories;
  unit: ReportUnit;
}): { rows: VelocityRow[]; average: number | null } {
  const all = [...input.histories.values()];
  const rows = input.sprints.map((sprint): VelocityRow => {
    const end = sprintEnd(sprint, Number.MAX_SAFE_INTEGER);
    const committed = scopeAt(all, sprint.id, sprint.startedAt).reduce(
      (sum, history) => sum + weight(history, sprint.startedAt, input.unit),
      0,
    );
    const completed = scopeAt(all, sprint.id, end)
      .filter((history) => categoryOf(input.categories, history.status.at(end)) === "done")
      .reduce((sum, history) => sum + weight(history, end, input.unit), 0);
    return { sprintId: sprint.id, name: sprint.name, committed: round(committed), completed: round(completed) };
  });
  const average = rows.length === 0 ? null : round(rows.reduce((sum, row) => sum + row.completed, 0) / rows.length);
  return { rows, average };
}

// ---------------------------------------------------------------------------------------------
// Sprint report (D9)

export type SprintReportRow = { itemId: string; added: boolean; estimate: number | null };
export type SprintReport = {
  completed: SprintReportRow[];
  notCompleted: SprintReportRow[];
  removed: SprintReportRow[];
};

export function sprintReport(input: {
  sprint: SprintInfo;
  histories: ReadonlyMap<string, ItemHistory>;
  categories: Categories;
  now: number;
}): SprintReport {
  const { sprint, histories, categories } = input;
  const start = sprint.startedAt;
  const end = sprintEnd(sprint, input.now);
  const all = [...histories.values()];
  const atStart = new Set(scopeAt(all, sprint.id, start).map((history) => history.item.id));
  const atEnd = new Set(scopeAt(all, sprint.id, end).map((history) => history.item.id));
  const enteredDuring = new Set(
    all
      .filter((history) =>
        history.sprint.list.some((change) => change.at > start && change.at <= end && change.to === sprint.id),
      )
      .map((history) => history.item.id),
  );
  const report: SprintReport = { completed: [], notCompleted: [], removed: [] };
  for (const history of all) {
    const id = history.item.id;
    if (!atStart.has(id) && !enteredDuring.has(id)) continue;
    const row: SprintReportRow = { itemId: id, added: !atStart.has(id), estimate: history.estimate.at(end) };
    if (!atEnd.has(id)) report.removed.push(row);
    else if (categoryOf(categories, history.status.at(end)) === "done") report.completed.push(row);
    else report.notCompleted.push(row);
  }
  return report;
}

// ---------------------------------------------------------------------------------------------
// Cumulative flow (D10)

export type FlowStatus = { id: string; name: string; category: StatusCategory; position: number };
export type FlowBand = { key: string; label: string; category: StatusCategory };
export type CumulativeFlow = {
  bands: FlowBand[];
  byCategory: boolean;
  points: { day: string; counts: Record<string, number> }[];
};

const CATEGORY_ORDER: StatusCategory[] = ["todo", "in_progress", "done"];

export function cumulativeFlow(input: {
  histories: ReadonlyMap<string, ItemHistory>;
  statuses: readonly FlowStatus[];
  days: readonly string[];
  timeZone: string;
  now: number;
}): CumulativeFlow {
  const { histories, statuses, days, timeZone, now } = input;
  const ordered = [...statuses].sort((a, b) => a.position - b.position);
  const byCategory = ordered.length > MAX_FLOW_BANDS;
  const bands: FlowBand[] = byCategory
    ? CATEGORY_ORDER.map((category) => ({ key: category, label: CATEGORY_LABELS[category], category }))
    : ordered.map((status) => ({ key: status.id, label: status.name, category: status.category }));
  const statusById = new Map(ordered.map((status) => [status.id, status]));
  const all = [...histories.values()];
  const points = days
    .map((day) => ({ day, at: Math.min(dayStart(addDays(day, 1), timeZone) - 1, now) }))
    .filter((point) => dayStart(point.day, timeZone) <= now)
    .map(({ day, at }) => {
      const counts: Record<string, number> = Object.fromEntries(bands.map((band) => [band.key, 0]));
      for (const history of all) {
        if (history.item.createdAt > at) continue;
        const status = statusById.get(history.status.at(at) ?? "");
        if (!status) continue;
        const key = byCategory ? status.category : status.id;
        counts[key] += 1;
      }
      return { day, counts };
    });
  return { bands, byCategory, points };
}

// ---------------------------------------------------------------------------------------------
// Created vs resolved (D11)

export type CreatedResolved = { label: string; created: number; resolved: number }[];

/** Entering a Done-category status from any other counts as resolved, each time (D11). */
function resolutions(history: ItemHistory, categories: Categories): number[] {
  return history.status.list
    .filter(
      (change) =>
        categoryOf(categories, change.to) === "done" && categoryOf(categories, change.from) !== "done",
    )
    .map((change) => change.at);
}

export function createdVsResolved(input: {
  histories: ReadonlyMap<string, ItemHistory>;
  categories: Categories;
  buckets: readonly Bucket[];
}): CreatedResolved {
  const rows = input.buckets.map((bucket) => ({ label: bucket.label, created: 0, resolved: 0 }));
  const find = (at: number) => input.buckets.findIndex((bucket) => at >= bucket.start && at < bucket.end);
  for (const history of input.histories.values()) {
    const created = find(history.item.createdAt);
    if (created >= 0) rows[created].created += 1;
    for (const at of resolutions(history, input.categories)) {
      const index = find(at);
      if (index >= 0) rows[index].resolved += 1;
    }
  }
  return rows;
}

/** Running totals, for the "Cumulative" switch (D11). */
export function cumulative(rows: CreatedResolved): CreatedResolved {
  let created = 0;
  let resolved = 0;
  return rows.map((row) => {
    created += row.created;
    resolved += row.resolved;
    return { label: row.label, created, resolved };
  });
}

// ---------------------------------------------------------------------------------------------
// Control chart (D12)

export type CyclePoint = { itemId: string; doneAt: number; days: number; rolling: number };
export type ControlChart = {
  points: CyclePoint[];
  /** Items that entered Done in the range without passing through In progress. */
  skipped: number;
  average: number | null;
  median: number | null;
};

const oneDecimal = (value: number) => Math.round(value * 10) / 10;

export function controlChart(input: {
  histories: ReadonlyMap<string, ItemHistory>;
  categories: Categories;
  from: number;
  to: number;
}): ControlChart {
  const { categories, from, to } = input;
  const found: Omit<CyclePoint, "rolling">[] = [];
  let skipped = 0;
  for (const history of input.histories.values()) {
    const entries = resolutions(history, categories).filter((at) => at >= from && at < to);
    if (entries.length === 0) continue;
    const doneAt = entries[entries.length - 1];
    let started: number | null =
      categoryOf(categories, history.status.at(history.item.createdAt)) === "in_progress" ? history.item.createdAt : null;
    if (started === null) {
      const first = history.status.list.find(
        (change) => change.at <= doneAt && categoryOf(categories, change.to) === "in_progress",
      );
      started = first?.at ?? null;
    }
    if (started === null) {
      skipped += 1;
      continue;
    }
    found.push({ itemId: history.item.id, doneAt, days: oneDecimal((doneAt - started) / DAY_MS) });
  }
  found.sort((a, b) => a.doneAt - b.doneAt || a.itemId.localeCompare(b.itemId));
  const points = found.map((point, index) => {
    const window = found.slice(Math.max(0, index - ROLLING_WINDOW + 1), index + 1);
    return { ...point, rolling: oneDecimal(window.reduce((sum, p) => sum + p.days, 0) / window.length) };
  });
  const sorted = points.map((point) => point.days).sort((a, b) => a - b);
  const median =
    sorted.length === 0
      ? null
      : sorted.length % 2 === 1
        ? sorted[(sorted.length - 1) / 2]
        : oneDecimal((sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2);
  return {
    points,
    skipped,
    average: sorted.length === 0 ? null : oneDecimal(sorted.reduce((sum, value) => sum + value, 0) / sorted.length),
    median,
  };
}

// ---------------------------------------------------------------------------------------------
// Counting by field (D20)

export type Slice = { key: string; label: string; count: number; other?: boolean };

/** Largest first, then by label; past the limit the rest fold into one "Other" (D20). */
export function foldSlices(slices: readonly Slice[], limit: number): Slice[] {
  const sorted = [...slices].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  if (sorted.length <= limit) return sorted;
  const rest = sorted.slice(limit);
  return [
    ...sorted.slice(0, limit),
    { key: "other", label: "Other", count: rest.reduce((sum, slice) => sum + slice.count, 0), other: true },
  ];
}
