import { parseSavedQuickFilters, QUICK_FILTERS, type QuickFilter } from "@/modules/boards/board-rules";
import { normalizeDueDate } from "@/modules/work-items/item-rules";
import type { StatusCategory } from "@/modules/workflows/workflow-rules";

/**
 * Sprint and backlog rules (area 5, Phase 8). Pure: no database, so they are unit tested and shared
 * with the backlog screen.
 */
export const SPRINT_STATES = ["planned", "active", "completed"] as const;
export type SprintState = (typeof SPRINT_STATES)[number];

export const MAX_SPRINT_NAME = 80;
export const MAX_SPRINT_GOAL = 500;
/** Planned sprints a project may hold at once (D3). */
export const MAX_PLANNED_SPRINTS = 20;
/** Items a sprint may hold, so completing it stays one transaction (D3, `README.md` 7.7). */
export const MAX_SPRINT_ITEMS = 300;
/** The longest a sprint may run, start to end (D3). */
export const MAX_SPRINT_DAYS = 365;
/** A new sprint runs two weeks unless someone chooses otherwise (D5). */
export const DEFAULT_SPRINT_DAYS = 14;
/** Rows moved together from the backlog in one go (D10). */
export const MAX_PLAN_ITEMS = 100;
/** Backlog rows loaded at first, and the most "Show more" reaches (D12). */
export const BACKLOG_ROWS = 100;
export const MAX_BACKLOG_ROWS = 1000;

/** Where unfinished items go when a sprint completes (5.4, D6). */
export const COMPLETION_DESTINATIONS = ["backlog", "sprint", "new"] as const;
export type CompletionDestination = (typeof COMPLETION_DESTINATIONS)[number];

/** One line, no control or format characters, as other names. */
const ONE_LINE = /^[^\p{C}]*$/u;
/** Plain text that may break lines. */
const PLAIN_TEXT = /^(?:[^\p{C}]|\r|\n|\t)*$/u;

/** A sprint name, trimmed, or null when it isn't one (D3). */
export function normalizeSprintName(input: string): string | null {
  const name = input.trim();
  if (name.length === 0 || name.length > MAX_SPRINT_NAME || !ONE_LINE.test(name)) return null;
  return name;
}

/** A sprint goal, trimmed; may be empty. Null when it is too long or holds control characters. */
export function normalizeSprintGoal(input: string): string | null {
  const goal = input.trim();
  if (goal.length > MAX_SPRINT_GOAL || !PLAIN_TEXT.test(goal)) return null;
  return goal;
}

/** The name suggested for a project's next sprint, such as "WEB Sprint 4" (D3). */
export function defaultSprintName(projectKey: string, number: number): string {
  return `${projectKey} Sprint ${number}`;
}

/** A calendar day `days` after another, both as `YYYY-MM-DD`. */
export function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** Whole days from one calendar day to another; negative when `to` is earlier. */
export function daysBetween(from: string, to: string): number {
  return Math.round(
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / (24 * 60 * 60 * 1000),
  );
}

/**
 * Whether a sprint's dates are allowed (D3): real days, the end on or after the start, at most a
 * year apart. A planned sprint may have none; a running one must have both.
 */
export function validSprintDates(
  start: string | null,
  end: string | null,
  required: boolean,
): boolean {
  if (start === null && end === null) return !required;
  if (start === null || end === null) return false;
  if (normalizeDueDate(start) !== start || normalizeDueDate(end) !== end) return false;
  const days = daysBetween(start, end);
  return days >= 0 && days <= MAX_SPRINT_DAYS;
}

/** Whether items may be planned into a sprint in this state (D4, D7). Completed sprints are kept as they ended. */
export function mayPlanInto(state: SprintState, deleted: boolean): boolean {
  return !deleted && (state === "planned" || state === "active");
}

/** An item left unfinished when its sprint completes: anything not in a Done status (D6). */
export function isUnfinished(category: StatusCategory): boolean {
  return category !== "done";
}

export type EstimateTotals = { count: number; estimate: number; unestimated: number };

/**
 * A section's totals (D9, D11): how many rows, the sum of their estimates, and how many have none.
 * Rows are standard items other than epics, so subtasks are never added twice. Missing estimates
 * count as zero.
 */
export function sumEstimates(rows: readonly { estimate: number | null }[]): EstimateTotals {
  let cents = 0;
  let unestimated = 0;
  for (const row of rows) {
    if (row.estimate === null) unestimated += 1;
    else cents += Math.round(row.estimate * 100);
  }
  return { count: rows.length, estimate: cents / 100, unestimated };
}

/** How far a sprint is from its end date, for the board's header (D16). */
export function sprintTimeLeft(endDate: string | null, today: string): string | null {
  if (endDate === null) return null;
  const days = daysBetween(today, endDate);
  if (days > 1) return `${days} days left`;
  if (days === 1) return "1 day left";
  if (days === 0) return "Ends today";
  return days === -1 ? "Ended yesterday" : `Ended ${-days} days ago`;
}

export type BacklogView = {
  filters: QuickFilter[];
  /** Saved filters chosen as quick filters (Phase 14 D22). */
  saved?: string[];
  text: string;
  rows: number;
  /** Only an epic's items, by the epic's number, or only items without one (Phase 9 D19). */
  epic?: number | "none";
};

/** What a backlog looks like in its address (D12): unknown values fall back to the defaults. */
export function parseBacklogView(query: {
  filter?: string | string[];
  saved?: string | string[];
  q?: string | string[];
  rows?: string | string[];
  epic?: string | string[];
}): BacklogView {
  const epic =
    query.epic === "none"
      ? ("none" as const)
      : typeof query.epic === "string" && /^[1-9]\d{0,8}$/.test(query.epic)
        ? Number(query.epic)
        : undefined;
  const raw = Array.isArray(query.filter) ? query.filter : query.filter ? query.filter.split(",") : [];
  const filters = QUICK_FILTERS.filter((filter) => raw.includes(filter));
  const text = (typeof query.q === "string" ? query.q : "").trim().slice(0, 100);
  const asked = typeof query.rows === "string" && /^\d{1,4}$/.test(query.rows) ? Number(query.rows) : 0;
  const rows = Math.min(
    MAX_BACKLOG_ROWS,
    Math.max(BACKLOG_ROWS, Math.ceil(asked / BACKLOG_ROWS) * BACKLOG_ROWS),
  );
  const saved = parseSavedQuickFilters(query.saved);
  return epic === undefined ? { filters, saved, text, rows } : { filters, saved, text, rows, epic };
}

/**
 * What a backlog's text box matches (D12): an item's number, typed alone or as its key, or words in
 * its summary. Null when there is nothing to match.
 */
export function backlogSearch(
  text: string,
  projectKey: string,
): { number: number | null; pattern: string } | null {
  const trimmed = text.trim();
  if (trimmed === "") return null;
  const key = new RegExp(`^(?:${projectKey}-)?([1-9]\\d{0,8})$`, "i").exec(trimmed);
  const pattern = `%${trimmed.toLowerCase().replace(/[\\%_]/g, "\\$&")}%`;
  return { number: key ? Number(key[1]) : null, pattern };
}
