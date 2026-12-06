import type { EstimateUnit, ProjectPermission } from "@/modules/permissions/project-permissions";

/**
 * Time tracking rules that need no database (9.5, Phase 12 C2, C4, D13 to D19): durations, work
 * dates, remaining time and who may correct a log. The schema, commands and screens share them.
 */

/** The longest duration anywhere: a log, the remaining time or an original estimate (D14). */
export const MAX_HOURS = 999;
export const MAX_MINUTES = MAX_HOURS * 60;
export const MAX_WORK_NOTE = 1000;
/** Work dates start here (D14). */
export const FIRST_WORK_DATE = "2000-01-01";

/** What a work log row is (C4): a new log, a correction of one, or the removal of one. */
export const WORK_LOG_KINDS = ["log", "correction", "removal"] as const;
export type WorkLogKind = (typeof WORK_LOG_KINDS)[number];

/** What logging work does to the remaining time (D17). */
export type RemainingChoice =
  | { kind: "reduce" }
  | { kind: "set"; minutes: number }
  | { kind: "leave" };

/** Hours (with up to two decimals) then minutes, either one optional. */
const DURATION = /^(?:(\d{1,4}(?:\.\d{1,2})?)\s*h)?\s*(?:(\d{1,5})\s*m)?$/;

/**
 * A duration typed as hours and minutes (D13): `3h`, `45m`, `1h 30m`, `1h30m` or `1.5h`. Whole
 * minutes; null for anything else (such as `1.33h`), for zero, or over 999 hours. `allowZero` is for
 * the remaining time.
 */
export function parseDuration(input: string, options: { allowZero?: boolean } = {}): number | null {
  const text = input.trim().toLowerCase();
  const match = DURATION.exec(text);
  if (text === "" || !match || (match[1] === undefined && match[2] === undefined)) return null;
  const total = (match[1] ? Number(match[1]) * 60 : 0) + (match[2] ? Number(match[2]) : 0);
  const whole = Math.round(total);
  if (Math.abs(total - whole) > 1e-6) return null;
  if (whole > MAX_MINUTES || (whole === 0 && !options.allowZero)) return null;
  return whole;
}

/** Minutes as people read them (D13): `1h 30m`, `2h`, `45m`, `0m`. */
export function formatDuration(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `${rest}m`;
  return rest === 0 ? `${hours}h` : `${hours}h ${rest}m`;
}

/** Whole minutes, 0 to 999 hours, or null for none; undefined when it isn't one. */
export function normalizeMinutes(input: unknown): number | null | undefined {
  if (input === null) return null;
  if (typeof input !== "number" || !Number.isInteger(input) || input < 0 || input > MAX_MINUTES) {
    return undefined;
  }
  return input;
}

/** Today's date in UTC as `YYYY-MM-DD`, moved by whole days. */
function utcDay(now: Date, days: number): string {
  return new Date(now.getTime() + days * 86_400_000).toISOString().slice(0, 10);
}

/**
 * The day work was done (D14): a real calendar day from 2000 on and not after today. Today is the
 * person's own; the server can't know their time zone, so it allows one day past UTC's today.
 */
export function normalizeWorkDate(input: unknown, now = new Date()): string | null {
  if (typeof input !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(input)) return null;
  const date = new Date(`${input}T00:00:00Z`);
  if (Number.isNaN(date.getTime()) || !date.toISOString().startsWith(input)) return null;
  if (input < FIRST_WORK_DATE || input > utcDay(now, 1)) return null;
  return input;
}

/** A work log's note (D14): plain text, any number of lines, up to 1,000 characters, trimmed. */
export function normalizeWorkNote(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const note = input.replace(/\r\n?/g, "\n").trim();
  if ([...note].length > MAX_WORK_NOTE) return null;
  // Control characters other than line breaks and tabs aren't text.
  if (/[\u0000-\u0008\u000B-\u001F\u007F]/.test(note)) return null;
  return note;
}

/**
 * The original estimate in minutes (C2): in an hours project the item's estimate, in a points
 * project its own original estimate. The other one is kept but not used.
 */
export function originalEstimateOf(
  unit: EstimateUnit,
  item: { estimate: number | null; originalEstimateMinutes: number | null },
): number | null {
  if (unit === "hours") return item.estimate === null ? null : Math.round(item.estimate * 60);
  return item.originalEstimateMinutes;
}

/**
 * The remaining time people see (D17): as set, or while empty the original estimate less the time
 * spent, never below zero. Null when there is neither.
 */
export function effectiveRemaining(stored: number | null, original: number | null, spent: number): number | null {
  if (stored !== null) return stored;
  if (original === null) return null;
  return Math.max(0, original - spent);
}

/**
 * What the stored remaining time becomes after logging `logged` minutes (D17). Reducing an empty one
 * leaves it empty: it already reads as the estimate less the time spent.
 */
export function remainingAfterLog(stored: number | null, choice: RemainingChoice, logged: number): number | null {
  switch (choice.kind) {
    case "leave":
      return stored;
    case "set":
      return choice.minutes;
    case "reduce":
      return stored === null ? null : Math.max(0, stored - logged);
  }
}

export type TimeSummary = {
  original: number | null;
  spent: number;
  remaining: number | null;
  /** Logged beyond the original estimate, when there is one (D19). */
  over: number;
};

export function timeSummary(original: number | null, spent: number, stored: number | null): TimeSummary {
  return {
    original,
    spent,
    remaining: effectiveRemaining(stored, original, spent),
    over: original === null ? 0 : Math.max(0, spent - original),
  };
}

/** The summary in words, beside the bar and for screen readers (D19). */
export function describeTime(summary: TimeSummary): string {
  const parts = [`${formatDuration(summary.spent)} logged`];
  parts.push(summary.remaining === null ? "no time remaining set" : `${formatDuration(summary.remaining)} remaining`);
  parts.push(summary.original === null ? "not estimated" : `${formatDuration(summary.original)} estimated`);
  const text = parts.join(", ");
  return summary.over > 0 ? `${text}; ${formatDuration(summary.over)} over the estimate` : text;
}

/** Who may correct or remove a log (C4, D15): its own person with "log work", or a project admin. */
export function mayCorrectLog(
  permissions: ReadonlySet<ProjectPermission>,
  userId: string,
  logUserId: string,
): boolean {
  return permissions.has("project.administer") || (logUserId === userId && permissions.has("items.log-work"));
}
