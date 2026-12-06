import { z } from "zod";

import type { ProjectPermission } from "@/modules/permissions/project-permissions";
import {
  findTransition,
  type StatusCategory,
  type TransitionRow,
} from "@/modules/workflows/workflow-rules";

/**
 * Board rules (area 4, Phase 7). Pure: no database, so they are unit tested and shared with the
 * board screen.
 */
export const BOARD_KINDS = ["scrum", "kanban"] as const;
export type BoardKind = (typeof BOARD_KINDS)[number];

export const MAX_COLUMNS = 20;
export const MAX_COLUMN_NAME = 40;
export const MAX_CARD_LIMIT = 999;
export const MAX_HIDE_DONE_DAYS = 365;
/** Kanban boards hide Done items older than this by default (4.7). */
export const DEFAULT_HIDE_DONE_DAYS = 14;
/** Cards loaded per column, and the most "Show more" reaches (D18). */
export const CARDS_PER_COLUMN = 100;
export const MAX_CARDS_PER_COLUMN = 1000;
/** "Recently updated" (4.5, D17). */
export const RECENT_HOURS = 24;
export const RANK_REBALANCE_BATCH = 500;

/** Epic lanes came with epics as parents (Phase 7 C2, Phase 9 D18). */
export const SWIMLANES = ["none", "assignee", "epic", "priority"] as const;
export type Swimlane = (typeof SWIMLANES)[number];
export const SWIMLANE_LABELS: Record<Swimlane, string> = {
  none: "None",
  assignee: "Assignee",
  epic: "Epic",
  priority: "Priority",
};
export const QUICK_FILTERS = ["mine", "recent"] as const;
export type QuickFilter = (typeof QUICK_FILTERS)[number];
export const QUICK_FILTER_LABELS: Record<QuickFilter, string> = {
  mine: "Only mine",
  recent: "Recently updated",
};

/** No control or format characters, as status names (Phase 6). */
const ONE_LINE = /^[^\p{C}]*$/u;

/** A column name, trimmed; null when it isn't one (D7). */
export function normalizeColumnName(input: string): string | null {
  const name = input.trim();
  if (name.length === 0 || name.length > MAX_COLUMN_NAME || !ONE_LINE.test(name)) return null;
  return name;
}

/** What an administrator saves (D6). A new column's ID is any text that isn't one of the board's. */
export type BoardSettings = {
  columns: { id: string; name: string; limit: number | null; statusIds: string[] }[];
  hideDoneAfterDays: number | null;
  /** Kanban only (5.6, Phase 8 D17). Left out, it stays as it was. */
  backlogEnabled?: boolean;
};

export const boardSettingsSchema: z.ZodType<BoardSettings> = z.strictObject({
  columns: z
    .array(
      z.strictObject({
        id: z.string().min(1).max(64),
        name: z.string().max(200),
        limit: z.number().int().nullable(),
        statusIds: z.array(z.uuid()).max(50),
      }),
    )
    .max(100),
  hideDoneAfterDays: z.number().int().nullable(),
  backlogEnabled: z.boolean().optional(),
});

export type BoardProblem =
  | { code: "column-count" }
  | { code: "column-name"; column: number }
  | { code: "duplicate-name"; column: number }
  | { code: "limit"; column: number }
  | { code: "unknown-status"; column: number }
  | { code: "status-twice"; column: number }
  | { code: "duplicate-id"; column: number }
  | { code: "days" }
  | { code: "backlog" };

/** Checks settings against D7 and the workflow's live statuses. Empty means valid. */
export function validateBoard(
  settings: BoardSettings,
  kind: BoardKind,
  liveStatusIds: readonly string[],
): BoardProblem[] {
  const problems: BoardProblem[] = [];
  const { columns } = settings;
  if (columns.length < 1 || columns.length > MAX_COLUMNS) problems.push({ code: "column-count" });
  const live = new Set(liveStatusIds);
  const names = new Set<string>();
  const ids = new Set<string>();
  const placed = new Set<string>();
  columns.forEach((column, index) => {
    const name = normalizeColumnName(column.name);
    if (!name) problems.push({ code: "column-name", column: index });
    else if (names.has(name.toLowerCase())) problems.push({ code: "duplicate-name", column: index });
    else names.add(name.toLowerCase());
    if (ids.has(column.id)) problems.push({ code: "duplicate-id", column: index });
    ids.add(column.id);
    const limitAllowed = kind === "kanban";
    if (
      column.limit !== null &&
      (!limitAllowed || column.limit < 1 || column.limit > MAX_CARD_LIMIT)
    ) {
      problems.push({ code: "limit", column: index });
    }
    for (const statusId of column.statusIds) {
      if (!live.has(statusId)) problems.push({ code: "unknown-status", column: index });
      else if (placed.has(statusId)) problems.push({ code: "status-twice", column: index });
      placed.add(statusId);
    }
  });
  const days = settings.hideDoneAfterDays;
  if (days !== null && (kind !== "kanban" || days < 1 || days > MAX_HIDE_DONE_DAYS)) {
    problems.push({ code: "days" });
  }
  // The backlog takes the first column, so the board needs another (D17).
  if (settings.backlogEnabled && (kind !== "kanban" || columns.length < 2)) {
    problems.push({ code: "backlog" });
  }
  return problems;
}

export function describeBoardProblem(problem: BoardProblem, settings: BoardSettings): string {
  const column = "column" in problem ? `Column ${problem.column + 1}` : "";
  const named =
    "column" in problem && settings.columns[problem.column]?.name.trim()
      ? `${column} (${settings.columns[problem.column].name.trim()})`
      : column;
  switch (problem.code) {
    case "column-count":
      return `A board has 1 to ${MAX_COLUMNS} columns.`;
    case "column-name":
      return `${column} needs a name of 1 to ${MAX_COLUMN_NAME} characters on one line.`;
    case "duplicate-name":
      return `${named} has the same name as another column.`;
    case "limit":
      return `${named} needs a limit from 1 to ${MAX_CARD_LIMIT}, or none.`;
    case "unknown-status":
      return `${named} holds a status that is no longer in the workflow. Reload the page.`;
    case "status-twice":
      return `${named} holds a status that is already in another column.`;
    case "duplicate-id":
      return `${named} appears twice. Reload the page.`;
    case "days":
      return `Hide Done items after 1 to ${MAX_HIDE_DONE_DAYS} days, or show them all.`;
    case "backlog":
      return "A backlog takes the first column off the board, so the board needs at least two columns.";
  }
}

/** A starting column per live status, in workflow order (D3). */
export function starterColumns<S extends { id: string; name: string }>(statuses: readonly S[]) {
  return statuses.map((status, position) => ({ name: status.name, position, statusIds: [status.id] }));
}

/**
 * Where a new status's own column goes (D4): after the last column holding a status of the same
 * category; with none, first for To do and last otherwise.
 */
export function newColumnPosition(
  columnCategories: readonly (readonly StatusCategory[])[],
  category: StatusCategory,
): number {
  for (let index = columnCategories.length - 1; index >= 0; index -= 1) {
    if (columnCategories[index].includes(category)) return index + 1;
  }
  return category === "todo" ? 0 : columnCategories.length;
}

/** A column name not yet taken on the board, without regard to case (D4). */
export function freeColumnName(wanted: string, taken: readonly string[]): string {
  const used = new Set(taken.map((name) => name.toLowerCase()));
  if (!used.has(wanted.toLowerCase())) return wanted;
  for (let suffix = 2; ; suffix += 1) {
    const tail = ` ${suffix}`;
    const name = wanted.slice(0, MAX_COLUMN_NAME - tail.length) + tail;
    if (!used.has(name.toLowerCase())) return name;
  }
}

/**
 * The statuses in a column that a drop can move a card into (D11): those the workflow has a
 * transition into from the card's status, whose extra permission the person holds, in workflow
 * order. The card's own status is never one.
 */
export function dropTargets<S extends { id: string }>(
  columnStatuses: readonly S[],
  currentStatusId: string,
  transitions: readonly Pick<TransitionRow, "fromStatusId" | "toStatusId" | "permission">[],
  permissions: ReadonlySet<ProjectPermission>,
): S[] {
  if (!permissions.has("items.transition")) return [];
  return columnStatuses.filter((status) => {
    const transition = findTransition(transitions, currentStatusId, status.id);
    return transition !== undefined && (!transition.permission || permissions.has(transition.permission));
  });
}

/** Whether a Done item is past the cutoff and hidden on a Kanban board (4.7, D17). */
export function hiddenAsOldDone(
  category: StatusCategory,
  statusChangedAt: Date,
  hideDoneAfterDays: number | null,
  now: Date,
): boolean {
  if (category !== "done" || hideDoneAfterDays === null) return false;
  return now.getTime() - statusChangedAt.getTime() > hideDoneAfterDays * 24 * 60 * 60 * 1000;
}

/** Whether a column shows as over its limit (4.3, D18). Counts are of cards the reader can view. */
export function overLimit(count: number, limit: number | null): boolean {
  return limit !== null && count > limit;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Saved filters chosen as quick filters, by ID, from an address (Phase 14 D22). At most 6. */
export function parseSavedQuickFilters(input: string | string[] | undefined): string[] {
  const raw = Array.isArray(input) ? input : input ? input.split(",") : [];
  return [...new Set(raw.map((value) => value.trim().toLowerCase()).filter((value) => UUID.test(value)))].slice(0, 6);
}

/** What a board looks like in its address (D17): unknown values fall back to the defaults. */
export function parseBoardView(query: {
  lanes?: string | string[];
  filter?: string | string[];
  saved?: string | string[];
  cards?: string | string[];
}): { lanes: Swimlane; filters: QuickFilter[]; saved: string[]; cards: number } {
  const lanes = SWIMLANES.find((lane) => lane === query.lanes) ?? "none";
  const raw = Array.isArray(query.filter) ? query.filter : query.filter ? query.filter.split(",") : [];
  const filters = QUICK_FILTERS.filter((filter) => raw.includes(filter));
  const asked = typeof query.cards === "string" && /^\d{1,4}$/.test(query.cards) ? Number(query.cards) : 0;
  const cards = Math.min(
    MAX_CARDS_PER_COLUMN,
    Math.max(CARDS_PER_COLUMN, Math.ceil(asked / CARDS_PER_COLUMN) * CARDS_PER_COLUMN),
  );
  return { lanes, filters, saved: parseSavedQuickFilters(query.saved), cards };
}
