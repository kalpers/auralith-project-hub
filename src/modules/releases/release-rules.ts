import { quote } from "@/modules/filters/filter-language";
import { normalizeDueDate } from "@/modules/work-items/item-rules";
import type { StatusCategory } from "@/modules/workflows/workflow-rules";

/**
 * Components and versions (1.5, area 13, Phase 15). Pure: no database, so they are unit tested and
 * shared with the screens.
 */

export const MAX_RELEASE_NAME = 100;
export const MAX_RELEASE_DESCRIPTION = 1000;
/** Components a project may hold (D1). */
export const MAX_COMPONENTS = 200;
/** Versions a project may hold, archived ones included (D6). */
export const MAX_VERSIONS = 500;
/** Components, and versions of each kind, on one item (D4, D10). */
export const MAX_ITEM_COMPONENTS = 20;
export const MAX_ITEM_VERSIONS = 20;
/** Items a version's screen lists at a time (D18). */
export const VERSION_ITEMS_PAGE = 50;
/** Items the release move job changes in one transaction (C2, D15). */
export const VERSION_MOVE_BATCH = 100;

export const VERSION_STATES = ["unreleased", "released", "archived"] as const;
export type VersionState = (typeof VERSION_STATES)[number];

/** How an item uses a version (13.2, D10). */
export const VERSION_KINDS = ["fix", "affects"] as const;
export type VersionKind = (typeof VERSION_KINDS)[number];

export const VERSION_STATE_LABELS: Record<VersionState, string> = {
  unreleased: "Unreleased",
  released: "Released",
  archived: "Archived",
};

/** One line, no control or format characters, as other names. */
const ONE_LINE = /^[^\p{C}]*$/u;
/** Plain text that may break lines. */
const PLAIN_TEXT = /^(?:[^\p{C}]|\r|\n|\t)*$/u;

/** A component or version name, trimmed, or null when it isn't one (D1, D6). */
export function normalizeReleaseName(input: string): string | null {
  const name = input.trim();
  if (name.length === 0 || name.length > MAX_RELEASE_NAME || !ONE_LINE.test(name)) return null;
  return name;
}

/** A description, trimmed; may be empty. Null when too long or it holds control characters. */
export function normalizeReleaseDescription(input: string): string | null {
  const description = input.trim();
  if (description.length > MAX_RELEASE_DESCRIPTION || !PLAIN_TEXT.test(description)) return null;
  return description;
}

/** Whether a version's dates are allowed (D6): each a real day or empty, the release on or after the start. */
export function validVersionDates(start: string | null, release: string | null): boolean {
  if (start !== null && normalizeDueDate(start) !== start) return false;
  if (release !== null && normalizeDueDate(release) !== release) return false;
  return start === null || release === null || start <= release;
}

/** The lifecycle steps (D8, D9, C3). Only released versions are archived (13.5). */
export const VERSION_STEPS = ["release", "unrelease", "archive", "unarchive"] as const;
export type VersionStep = (typeof VERSION_STEPS)[number];

const STEP_FROM: Record<VersionStep, VersionState> = {
  release: "unreleased",
  unrelease: "released",
  archive: "released",
  unarchive: "archived",
};
const STEP_TO: Record<VersionStep, VersionState> = {
  release: "released",
  unrelease: "unreleased",
  archive: "archived",
  unarchive: "released",
};

/** The state a step leads to, or null when the version's state doesn't allow it. */
export function stepTarget(state: VersionState, step: VersionStep): VersionState | null {
  return STEP_FROM[step] === state ? STEP_TO[step] : null;
}

/** Whether items may newly take a version as a fix or affects version (D12). */
export function mayChooseVersion(state: VersionState): boolean {
  return state !== "archived";
}

/** Whether a version is past its release date without being released (D7), in the organization's day. */
export function isOverdue(state: VersionState, releaseDate: string | null, today: string): boolean {
  return state === "unreleased" && releaseDate !== null && releaseDate < today;
}

type Ordered = { name: string; startDate: string | null; releaseDate: string | null };

/** Versions in order (D7): by release date with empty ones last, then start date, then name. */
export function compareVersions(a: Ordered, b: Ordered): number {
  const byDate = (x: string | null, y: string | null) =>
    x === y ? 0 : x === null ? 1 : y === null ? -1 : x < y ? -1 : 1;
  return (
    byDate(a.releaseDate, b.releaseDate) ||
    byDate(a.startDate, b.startDate) ||
    a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) ||
    (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
  );
}

/** Components by name, ignoring case, as pickers and the default assignee choice read them. */
export function compareNames(a: { name: string }, b: { name: string }): number {
  return a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
}

/**
 * Who a new item without an assignee is given (1.5, D3): the default assignee of its first
 * component by name that has one who can still be assigned. Null when none can.
 */
export function defaultAssignee(
  components: readonly { name: string; defaultAssigneeUserId: string | null }[],
  assignable: ReadonlySet<string>,
): string | null {
  for (const component of [...components].sort(compareNames)) {
    const person = component.defaultAssigneeUserId;
    if (person && assignable.has(person)) return person;
  }
  return null;
}

/** An item's components or versions of one kind as stored and compared: IDs, no repeats, sorted. */
export function normalizeIdList(input: unknown, max: number): string[] | null {
  if (!Array.isArray(input)) return null;
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!input.every((value) => typeof value === "string" && UUID.test(value))) return null;
  const ids = [...new Set((input as string[]).map((value) => value.toLowerCase()))].sort();
  return ids.length > max ? null : ids;
}

/** A list after adding and removing IDs, sorted (bulk edit, D24). */
export function changedIds(current: readonly string[], add: readonly string[], remove: readonly string[]): string[] {
  const removed = new Set(remove);
  return [...new Set([...current.filter((id) => !removed.has(id)), ...add])].sort();
}

export type ProgressCounts = { todo: number; inProgress: number; done: number };

/** A version's progress (13.4, D16) from counts per status category. */
export function versionProgress(rows: readonly { category: StatusCategory; count: number }[]): ProgressCounts & {
  total: number;
  /** Whole percent done, rounded down, so 100 means everything is done. */
  percentDone: number;
} {
  const of = (category: StatusCategory) => rows.find((row) => row.category === category)?.count ?? 0;
  const counts = { todo: of("todo"), inProgress: of("in_progress"), done: of("done") };
  const total = counts.todo + counts.inProgress + counts.done;
  return { ...counts, total, percentDone: total === 0 ? 0 : Math.floor((counts.done * 100) / total) };
}

export type NoteItem = { key: string; summary: string; typeId: string; typeName: string };
export type NoteGroup = { typeName: string; items: { key: string; summary: string }[] };

/**
 * Release notes (13.4, D17): finished items grouped by type, types in the given order (unknown ones
 * last, by name), items by key within each.
 */
export function groupReleaseNotes(items: readonly NoteItem[], typeOrder: readonly string[]): NoteGroup[] {
  const byType = new Map<string, NoteItem[]>();
  for (const item of items) byType.set(item.typeId, [...(byType.get(item.typeId) ?? []), item]);
  const rank = (typeId: string) => {
    const at = typeOrder.indexOf(typeId);
    return at === -1 ? typeOrder.length : at;
  };
  const keyOrder = (a: string, b: string) => {
    const [ap, an] = splitKey(a);
    const [bp, bn] = splitKey(b);
    return ap === bp ? an - bn : ap < bp ? -1 : 1;
  };
  return [...byType.entries()]
    .sort(([a, aItems], [b, bItems]) => rank(a) - rank(b) || aItems[0].typeName.localeCompare(bItems[0].typeName))
    .map(([, group]) => ({
      typeName: group[0].typeName,
      items: [...group].sort((a, b) => keyOrder(a.key, b.key)).map(({ key, summary }) => ({ key, summary })),
    }));
}

function splitKey(key: string): [string, number] {
  const at = key.lastIndexOf("-");
  return [key.slice(0, at), Number(key.slice(at + 1))];
}

/** Release notes as plain text for "Copy as text" (D17): no markup, one line per item. */
export function releaseNotesText(projectName: string, versionName: string, groups: readonly NoteGroup[]): string {
  const lines = [`Release notes: ${projectName} ${versionName}`];
  if (groups.length === 0) lines.push("", "No finished items.");
  for (const group of groups) {
    lines.push("", group.typeName);
    for (const item of group.items) lines.push(`- ${item.key} ${item.summary}`);
  }
  return `${lines.join("\n")}\n`;
}

/** The search for a version's or component's items on the list screen (D5, D18), the name quoted. */
export function releaseSearchText(projectKey: string, field: "fix version" | "affects version" | "component", name: string): string {
  return `project = ${projectKey} and ${field} = ${quote(name, true)}`;
}
