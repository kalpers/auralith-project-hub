/**
 * Timeline rules (6.3, 6.4, Phase 9 D13 to D16). Pure: no database, so they are unit tested and
 * shared with the timeline screen. Days are calendar days as `YYYY-MM-DD`, counted in UTC.
 */

export const ZOOMS = ["weeks", "months", "quarters"] as const;
export type Zoom = (typeof ZOOMS)[number];
export const ZOOM_LABELS: Record<Zoom, string> = { weeks: "Weeks", months: "Months", quarters: "Quarters" };
/** Pixels per day at each zoom. */
export const DAY_WIDTH: Record<Zoom, number> = { weeks: 28, months: 8, quarters: 3 };

/** Epics on one timeline, and children shown under an expanded epic (D14). */
export const MAX_TIMELINE_EPICS = 200;
export const MAX_OPEN_EPICS = 20;

export type TimelineView = { zoom: Zoom; open: number[]; showDone: boolean };

/** What a timeline looks like in its address: unknown values fall back to the defaults. */
export function parseTimelineView(query: {
  zoom?: string | string[];
  open?: string | string[];
  done?: string | string[];
}): TimelineView {
  const zoom = ZOOMS.find((candidate) => candidate === query.zoom) ?? "months";
  const raw = typeof query.open === "string" ? query.open.split(",") : [];
  const open = [...new Set(raw.filter((part) => /^[1-9]\d{0,8}$/.test(part)).map(Number))].slice(
    0,
    MAX_OPEN_EPICS,
  );
  return { zoom, open, showDone: query.done === "show" };
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** A day as a whole number of days since 1970-01-01. */
export function dayNumber(day: string): number {
  return Math.round(Date.parse(`${day}T00:00:00Z`) / DAY_MS);
}

export function dayFromNumber(value: number): string {
  return new Date(value * DAY_MS).toISOString().slice(0, 10);
}

export function addDays(day: string, days: number): string {
  return dayFromNumber(dayNumber(day) + days);
}

function startOfMonth(day: string): string {
  return `${day.slice(0, 7)}-01`;
}

function nextMonth(day: string): string {
  const [year, month] = day.split("-").map(Number);
  return month === 12 ? `${year + 1}-01-01` : `${year}-${String(month + 1).padStart(2, "0")}-01`;
}

/**
 * The days a timeline spans: from the month before the earliest date (or today) to the month after
 * the latest, whole months, at least six of them.
 */
export function timelineRange(days: readonly (string | null)[], today: string): { start: string; end: string } {
  const known = [...days.filter((day): day is string => day !== null), today].sort();
  const start = startOfMonth(addDays(startOfMonth(known[0]), -1));
  let end = nextMonth(nextMonth(known[known.length - 1]));
  while (dayNumber(end) - dayNumber(start) < 180) end = nextMonth(end);
  return { start, end: addDays(end, -1) };
}

export type BarShape =
  | { kind: "bar"; left: number; width: number }
  | { kind: "marker"; left: number; day: string }
  | { kind: "none" };

/**
 * Where an item sits (D14): a bar from start through due, a marker on its one date, or nothing.
 * `left` and `width` are in pixels from the range's first day; a bar covers whole days.
 */
export function barShape(
  item: { startDate: string | null; dueDate: string | null },
  rangeStart: string,
  dayWidth: number,
): BarShape {
  const origin = dayNumber(rangeStart);
  const { startDate, dueDate } = item;
  if (startDate && dueDate) {
    return {
      kind: "bar",
      left: (dayNumber(startDate) - origin) * dayWidth,
      width: (dayNumber(dueDate) - dayNumber(startDate) + 1) * dayWidth,
    };
  }
  const day = startDate ?? dueDate;
  if (!day) return { kind: "none" };
  return { kind: "marker", left: (dayNumber(day) - origin) * dayWidth + dayWidth / 2, day };
}

export type DragMode = "move" | "start" | "end";

/**
 * The dates after a drag of `deltaDays` (D15): moving shifts both, dragging an end changes one and
 * stops at the other, so the start never passes the due date.
 */
export function draggedDates(
  dates: { startDate: string; dueDate: string },
  mode: DragMode,
  deltaDays: number,
): { startDate: string; dueDate: string } {
  const start = dayNumber(dates.startDate);
  const due = dayNumber(dates.dueDate);
  if (mode === "move") {
    return { startDate: dayFromNumber(start + deltaDays), dueDate: dayFromNumber(due + deltaDays) };
  }
  if (mode === "start") return { startDate: dayFromNumber(Math.min(start + deltaDays, due)), dueDate: dates.dueDate };
  return { startDate: dates.startDate, dueDate: dayFromNumber(Math.max(due + deltaDays, start)) };
}

/** Whole days a pointer moved, rounded to the nearest day. */
export function snapToDays(pixels: number, dayWidth: number): number {
  return Math.round(pixels / dayWidth);
}

/**
 * Whether a blocked item starts on or before the day its blocker ends (D16). An item with one date
 * uses it for both ends; one with none never clashes.
 */
export function clashes(
  blocker: { startDate: string | null; dueDate: string | null },
  blocked: { startDate: string | null; dueDate: string | null },
): boolean {
  const blockerEnd = blocker.dueDate ?? blocker.startDate;
  const blockedStart = blocked.startDate ?? blocked.dueDate;
  return blockerEnd !== null && blockedStart !== null && blockedStart <= blockerEnd;
}

export type ScaleMark = { label: string; left: number; width: number };

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * The heading marks for a range at a zoom: weeks start on Mondays and are labelled by their Monday,
 * months by name and year, quarters as "Q1 2027". Marks are clipped to the range.
 */
export function scaleMarks(range: { start: string; end: string }, zoom: Zoom): ScaleMark[] {
  const width = DAY_WIDTH[zoom];
  const origin = dayNumber(range.start);
  const last = dayNumber(range.end);
  const marks: ScaleMark[] = [];
  const push = (from: number, to: number, label: string) => {
    const a = Math.max(from, origin);
    const b = Math.min(to, last + 1);
    if (b > a) marks.push({ label, left: (a - origin) * width, width: (b - a) * width });
  };
  if (zoom === "weeks") {
    // 1970-01-01 was a Thursday, so Mondays are days ≡ 4 (mod 7).
    let monday = origin - ((((origin - 4) % 7) + 7) % 7);
    while (monday <= last) {
      const day = dayFromNumber(monday);
      push(monday, monday + 7, `${MONTHS[Number(day.slice(5, 7)) - 1]} ${Number(day.slice(8, 10))}`);
      monday += 7;
    }
    return marks;
  }
  let month = startOfMonth(range.start);
  while (dayNumber(month) <= last) {
    const [year, number] = month.split("-").map(Number);
    if (zoom === "months") {
      const next = nextMonth(month);
      push(dayNumber(month), dayNumber(next), `${MONTHS[number - 1]} ${year}`);
      month = next;
    } else {
      const quarterStart = `${year}-${String(Math.floor((number - 1) / 3) * 3 + 1).padStart(2, "0")}-01`;
      const end = nextMonth(nextMonth(nextMonth(quarterStart)));
      push(dayNumber(quarterStart), dayNumber(end), `Q${Math.floor((number - 1) / 3) + 1} ${year}`);
      month = end;
    }
  }
  return marks;
}
