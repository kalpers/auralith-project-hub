import type { ProjectTemplate } from "@/modules/permissions/project-permissions";

/**
 * Rules for work items that need no database (Phase 5): types, priorities, keys, labels, subtasks
 * and per-field conflicts. The schema, commands and screens share them.
 */

/**
 * Three levels (6.1, Phase 9 C2): epics hold standard items, which sit in the backlog and on boards;
 * subtasks belong to one standard item (2.5, D8).
 */
export const ITEM_LEVELS = ["epic", "standard", "subtask"] as const;
export type ItemLevel = (typeof ITEM_LEVELS)[number];

/** Our own icon names, drawn by the item type icon component (D1). */
export const ITEM_ICONS = [
  "epic",
  "story",
  "task",
  "bug",
  "subtask",
  "idea",
  "risk",
  "chore",
] as const;
export type ItemIcon = (typeof ITEM_ICONS)[number];

/** The built-in types every organization starts with (2.1, D1). */
export const BUILT_IN_TYPES = [
  { builtIn: "epic", name: "Epic", icon: "epic", level: "epic" },
  { builtIn: "story", name: "Story", icon: "story", level: "standard" },
  { builtIn: "task", name: "Task", icon: "task", level: "standard" },
  { builtIn: "bug", name: "Bug", icon: "bug", level: "standard" },
  { builtIn: "subtask", name: "Subtask", icon: "subtask", level: "subtask" },
] as const satisfies readonly { builtIn: string; name: string; icon: ItemIcon; level: ItemLevel }[];
export type BuiltInType = (typeof BUILT_IN_TYPES)[number]["builtIn"];
export const BUILT_IN_KEYS = BUILT_IN_TYPES.map((type) => type.builtIn);

/** Which built-in types a template turns on (1.3, Phase 4 C3, D2). */
export const TEMPLATE_TYPES: Record<ProjectTemplate, readonly BuiltInType[]> = {
  scrum: ["epic", "story", "task", "bug", "subtask"],
  kanban: ["epic", "story", "task", "bug", "subtask"],
  basic: ["task", "bug", "subtask"],
};

/** Seeded priorities, highest first (C4). Organization admins edit them (Phase 20). */
export const DEFAULT_PRIORITIES = ["Highest", "High", "Medium", "Low", "Lowest"] as const;
export const DEFAULT_PRIORITY = "Medium";

export const MAX_SUMMARY = 255;
export const MAX_TYPE_NAME = 40;
export const MAX_LABELS = 20;
export const MAX_LABEL = 50;
export const MAX_NOTE = 500;
export const MAX_RESTRICTION_MEMBERS = 100;
export const PAGE_SIZE = 50;

/** Plain text on one line, without control characters. */
const ONE_LINE = /^[^\p{C}]*$/u;

/** A summary, trimmed, or null when it isn't one (D5). */
export function normalizeSummary(input: string): string | null {
  const summary = input.trim();
  if (summary.length === 0 || summary.length > MAX_SUMMARY || !ONE_LINE.test(summary)) return null;
  return summary;
}

export function normalizeTypeName(input: string): string | null {
  const name = input.trim();
  if (name.length === 0 || name.length > MAX_TYPE_NAME || !ONE_LINE.test(name)) return null;
  return name;
}

const LABEL = /^[\p{L}\p{N}._-]{1,50}$/u;

/**
 * Labels as typed, without repeats (matched without regard to case), or null when one isn't a label
 * or there are too many (D5).
 */
export function normalizeLabels(input: readonly string[]): string[] | null {
  const seen = new Set<string>();
  const labels: string[] = [];
  for (const raw of input) {
    const label = raw.trim();
    if (label === "") continue;
    if (!LABEL.test(label)) return null;
    const folded = label.toLowerCase();
    if (seen.has(folded)) continue;
    seen.add(folded);
    labels.push(label);
  }
  return labels.length > MAX_LABELS ? null : labels;
}

/** Labels typed in one box, separated by spaces or commas. */
export function splitLabels(input: string): string[] {
  return input.split(/[\s,]+/).filter(Boolean);
}

/** A due date as `YYYY-MM-DD`, a real calendar day, or null. */
export function normalizeDueDate(input: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input)) return null;
  const date = new Date(`${input}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(input) ? input : null;
}

/** Estimates are 0 to 9,999.99, in the project's unit (5.5, Phase 8 D14). */
export const MAX_ESTIMATE = 9999.99;

/**
 * An estimate from a number or typed text: at most two decimals, from 0 to 9,999.99. Null for an
 * empty one; undefined when it isn't an estimate.
 */
export function normalizeEstimate(input: unknown): number | null | undefined {
  if (input === null) return null;
  let text: string;
  if (typeof input === "number") {
    if (!Number.isFinite(input)) return undefined;
    text = String(input);
  } else if (typeof input === "string") {
    text = input.trim();
    if (text === "") return null;
  } else return undefined;
  if (!/^\d{1,4}(\.\d{1,2})?$/.test(text)) return undefined;
  const value = Number(text);
  return value >= 0 && value <= MAX_ESTIMATE ? value : undefined;
}

/** An estimate as people read it: no trailing zeros, with the unit. */
export function formatEstimate(value: number, unit: "points" | "hours"): string {
  const number = String(Math.round(value * 100) / 100);
  if (unit === "hours") return `${number} h`;
  return value === 1 ? "1 point" : `${number} points`;
}

export type ItemKey = { projectKey: string; number: number };

/** `WEB-12`, in any case (D4). Null for anything else, which looks the same as a missing item. */
export function parseItemKey(input: string): ItemKey | null {
  const match = /^([A-Za-z]{2,10})-([1-9]\d{0,8})$/.exec(input.trim());
  if (!match) return null;
  return { projectKey: match[1].toUpperCase(), number: Number(match[2]) };
}

export function formatItemKey(projectKey: string, number: number): string {
  return `${projectKey}-${number}`;
}

/**
 * Whether an item of this level may have this parent, in its own project (2.5, 6.1, Phase 9 D1): an
 * epic has none, a standard item has none or an epic, and a subtask has a standard item.
 */
export function mayHaveParent(
  level: ItemLevel,
  parent: { level: ItemLevel; projectId: string } | null,
  projectId: string,
): boolean {
  if (level === "epic") return parent === null;
  if (parent === null) return level === "standard";
  if (parent.projectId !== projectId) return false;
  return level === "standard" ? parent.level === "epic" : parent.level === "standard";
}

/** Whether a start and due date may stand together: start on or before due (Phase 9 C1, D20). */
export function datesInOrder(start: string | null, due: string | null): boolean {
  return start === null || due === null || start <= due;
}

/** Link types every organization starts with (2.6, Phase 9 D7). Blocks is drawn on the timeline. */
export const BUILT_IN_LINK_TYPES = [
  { builtIn: "blocks", name: "Blocks", outward: "blocks", inward: "is blocked by", symmetric: false },
  { builtIn: "relates", name: "Relates", outward: "relates to", inward: "relates to", symmetric: true },
  {
    builtIn: "duplicates",
    name: "Duplicates",
    outward: "duplicates",
    inward: "is duplicated by",
    symmetric: false,
  },
  { builtIn: "clones", name: "Clones", outward: "clones", inward: "is cloned from", symmetric: false },
] as const;
export type BuiltInLinkType = (typeof BUILT_IN_LINK_TYPES)[number]["builtIn"];
export const BUILT_IN_LINK_KEYS = BUILT_IN_LINK_TYPES.map((type) => type.builtIn);
export const MAX_LINK_PHRASE = 40;

/** Links one item may have, hidden ones counted (Phase 9 D11). */
export const MAX_LINKS = 500;

/**
 * How a link is stored (Phase 9 D8): as asked, or for a symmetric type with the smaller ID first, so
 * "A relates to B" and "B relates to A" are one row.
 */
export function storedLink(
  symmetric: boolean,
  from: string,
  to: string,
): { sourceItemId: string; targetItemId: string } {
  if (symmetric && to < from) return { sourceItemId: to, targetItemId: from };
  return { sourceItemId: from, targetItemId: to };
}

/** The phrase a link reads with from one of its ends: the source sees outward, the target inward. */
export function linkPhrase(
  type: { outward: string; inward: string },
  link: { sourceItemId: string },
  fromItemId: string,
): string {
  return link.sourceItemId === fromItemId ? type.outward : type.inward;
}

/** Epic children shown at once on its screen and timeline (Phase 9 D6, D14). */
export const CHILD_PAGE = 100;

/**
 * An epic's progress (6.2, Phase 9 D5) over its visible standard children: done by status category,
 * estimates in the project's unit with missing ones counted apart.
 */
export type Progress = {
  items: number;
  done: number;
  estimate: number;
  doneEstimate: number;
  unestimated: number;
};

export const NO_PROGRESS: Progress = { items: 0, done: 0, estimate: 0, doneEstimate: 0, unestimated: 0 };

/** A share as a whole percent, rounded down so 99.6% never reads as done. */
export function percentOf(part: number, whole: number): number {
  return whole <= 0 ? 0 : Math.floor((part / whole) * 100);
}

/** Progress in words, for screen readers and as the bar's label (6.2). */
export function describeProgress(progress: Progress, unit: "points" | "hours"): string {
  if (progress.items === 0) return "No items yet";
  const items = `${progress.done} of ${progress.items} ${progress.items === 1 ? "item" : "items"} done`;
  if (progress.estimate === 0 && progress.unestimated === progress.items) return `${items}, none estimated`;
  const amount = (value: number) => String(Math.round(value * 100) / 100);
  const estimate = `${amount(progress.doneEstimate)} of ${amount(progress.estimate)} ${unit === "hours" ? "hours" : "points"} done`;
  const missing = progress.unestimated > 0 ? `, ${progress.unestimated} not estimated` : "";
  return `${items}; ${estimate}${missing}`;
}

/** Type changes stay within a level (D9). */
export function mayChangeType(from: ItemLevel, to: ItemLevel): boolean {
  return from === to;
}

/** JSON with keys in order, so two values compare the same however they were stored. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value as Record<string, unknown>)
        .sort()
        .map((key) => [key, sortKeys((value as Record<string, unknown>)[key])]),
    );
  }
  return value;
}

/**
 * Whether the value a browser last showed is still the current one (2.9, D15). Labels compare as
 * sets, without regard to case or order; so do components and versions (Phase 15 D13).
 */
export function sameFieldValue(field: EditableField, shown: unknown, current: unknown): boolean {
  if (field === "labels" || isIdListField(field)) {
    const fold = (list: unknown) =>
      Array.isArray(list)
        ? [...new Set(list.map((label) => String(label).toLowerCase()))].sort()
        : list;
    return canonicalJson(fold(shown)) === canonicalJson(fold(current));
  }
  return canonicalJson(shown ?? null) === canonicalJson(current ?? null);
}

/** Fields edited one at a time on the item screen (D15). */
export const EDITABLE_FIELDS = [
  "summary",
  "description",
  "type",
  "priority",
  "assignee",
  "labels",
  "startDate",
  "dueDate",
  "estimate",
  // Phase 15 D4, D10, D13: lists of IDs.
  "components",
  "fixVersions",
  "affectsVersions",
] as const;
export type EditableField = (typeof EDITABLE_FIELDS)[number];

/** Fields whose value is a list of IDs: an item's components and versions (Phase 15 D13). */
export const ID_LIST_FIELDS = ["components", "fixVersions", "affectsVersions"] as const;
export type IdListField = (typeof ID_LIST_FIELDS)[number];

export function isIdListField(field: string): field is IdListField {
  return (ID_LIST_FIELDS as readonly string[]).includes(field);
}

/**
 * What history records, besides the editable fields (D20). Phase 6 adds status and resolution;
 * `status-moved` is a move made by a published workflow change rather than a transition (C1).
 * Phase 8 adds the estimate (an editable field) and the sprint (D2), so reports can be rebuilt (C4).
 * Phase 9 adds the start date (editable), the epic as `parent` and links, both by item ID (D12).
 * Phase 10 adds custom field values, with the field's ID (D10). Phase 11 adds attachments by ID.
 * Phase 12 adds the remaining time and a points project's original estimate, in minutes (D11).
 * Phase 15 adds components, fix versions and affects versions (editable), as sorted ID lists.
 */
export const HISTORY_FIELDS = [
  ...EDITABLE_FIELDS,
  "created",
  "restriction",
  "status",
  "status-moved",
  "resolution",
  "sprint",
  "parent",
  "link",
  "custom-field",
  "attachment",
  "time-remaining",
  "original-estimate",
  // Phase 18: moved to another project (from and to are the keys), and into or out of the trash.
  "moved",
  "trashed",
] as const;
export type HistoryField = (typeof HISTORY_FIELDS)[number];

export const ACCESS_REQUEST_STATES = ["open", "dismissed", "granted"] as const;
export type AccessRequestState = (typeof ACCESS_REQUEST_STATES)[number];

/** Sortable list columns (D26). */
export const LIST_SORTS = [
  "key",
  "type",
  "summary",
  "priority",
  "assignee",
  "reporter",
  "due",
  "updated",
  "status",
] as const;
export type ListSort = (typeof LIST_SORTS)[number];
