/**
 * Rules for archiving, key changes, cloning, moving and the trash (Phase 18). No database needed.
 */

/** Days an item stays in the project's trash before it is purged (2.10, D20). A constant, not a setting. */
export const TRASH_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Items purged, or an archived project's items deleted, per transaction (D20, README 7.7). */
export const PURGE_BATCH = 100;

/** Subtasks a clone or a move handles in one request (D12, D15). */
export const SUBTASK_LIMIT = 200;

/** Whole days left before an item in the trash is purged, never below zero. */
export function trashDaysLeft(deletedAt: Date, now: Date): number {
  const left = (deletedAt.getTime() + TRASH_DAYS * DAY_MS - now.getTime()) / DAY_MS;
  return Math.max(0, Math.ceil(left));
}

/** When an item deleted at this time may be purged. */
export function trashExpiry(deletedAt: Date): Date {
  return new Date(deletedAt.getTime() + TRASH_DAYS * DAY_MS);
}

/** A project key as typed: capitals, 2 to 10 letters (1.2). Null when it isn't one. */
export function normalizeNewKey(value: string): string | null {
  const key = value.trim().toUpperCase();
  return /^[A-Z]{2,10}$/.test(key) ? key : null;
}

/** What a move takes from the item and gives up, shown before the mover confirms (2.8, D13). */
export type MoveDrop = {
  kind: "component" | "version" | "field" | "epic" | "sprint" | "assignee" | "status";
  /** A name the mover can read; never a value. */
  label: string;
};

export type MoveFacts = {
  /** The item's components, fix versions and affects versions: names. */
  components: readonly string[];
  versions: readonly string[];
  /** Custom fields with a value that the target project doesn't use for the item's type. */
  unusedFields: readonly string[];
  hasEpic: boolean;
  inSprint: boolean;
  /** The assignee can't be assigned in the target project. */
  assigneeUnavailable: boolean;
  assigneeName: string | null;
  /** The status in the target workflow: the same name, or its initial one. */
  statusChange: { from: string; to: string } | null;
};

/** The list the mover confirms. Nothing is listed that stays as it is. */
export function planMoveDrops(facts: MoveFacts): MoveDrop[] {
  const drops: MoveDrop[] = [];
  for (const label of facts.components) drops.push({ kind: "component", label });
  for (const label of facts.versions) drops.push({ kind: "version", label });
  for (const label of facts.unusedFields) drops.push({ kind: "field", label });
  if (facts.hasEpic) drops.push({ kind: "epic", label: "Epic" });
  if (facts.inSprint) drops.push({ kind: "sprint", label: "Sprint" });
  if (facts.assigneeUnavailable && facts.assigneeName) {
    drops.push({ kind: "assignee", label: facts.assigneeName });
  }
  if (facts.statusChange) {
    drops.push({ kind: "status", label: `${facts.statusChange.from} becomes ${facts.statusChange.to}` });
  }
  return drops;
}

/**
 * The status an item gets in a target workflow: the one with the same name, ignoring case, else the
 * workflow's initial status (D13).
 */
export function mapStatus<T extends { id: string; name: string }>(
  currentName: string,
  targets: readonly T[],
  initialId: string,
): T | undefined {
  const wanted = currentName.trim().toLowerCase();
  return targets.find((status) => status.name.trim().toLowerCase() === wanted) ?? targets.find((status) => status.id === initialId);
}
