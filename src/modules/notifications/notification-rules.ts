import type { RichText } from "@/modules/work-items/content";
import type { HistoryField } from "@/modules/work-items/item-rules";

import type { EmailChoice, NotificationKind } from "./notification-kinds";

/** Changes by one person to one item this close together share a notice (11.4, D11). */
export const GROUP_WINDOW_SECONDS = 120;
/** An email later than this is dropped (D22). */
export const EMAIL_LATE_HOURS = 24;
/** Notices are deleted this long after their last update (D19). */
export const KEPT_DAYS = 90;
/** Notices per page (D16). */
export const PAGE_SIZE = 50;
/** More unread than this shows as 99+ (D16). */
export const COUNTED = 100;
/** A comment's excerpt in the list, in characters (D16). */
export const EXCERPT = 200;
/** Due date reminders go from this hour, the day before, in the organization's time zone (C2). */
export const REMIND_HOUR = 8;
/** Items reminded per transaction (D12). */
export const REMIND_BATCH = 200;
/** The most people one outbox event may name. */
export const MAX_NAMED = 500;
/** Field names a notice keeps (D10). More are counted, not kept. */
export const MAX_FIELDS = 20;

/** How many times a document mentions each person. */
export function mentionCounts(doc: RichText | null | undefined): Map<string, number> {
  const counts = new Map<string, number>();
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) value.forEach(visit);
    else if (value && typeof value === "object") {
      const node = value as { type?: string; attrs?: { id?: unknown }; content?: unknown };
      if (node.type === "mention" && typeof node.attrs?.id === "string") {
        counts.set(node.attrs.id, (counts.get(node.attrs.id) ?? 0) + 1);
      }
      visit(node.content);
    }
  };
  visit(doc?.content);
  return counts;
}

/** People mentioned more times after than before (D8), so moving text tells nobody twice. */
export function newlyMentioned(
  before: RichText | null | undefined,
  after: RichText | null | undefined,
): string[] {
  const earlier = mentionCounts(before);
  return [...mentionCounts(after)]
    .filter(([id, times]) => times > (earlier.get(id) ?? 0))
    .map(([id]) => id)
    .sort();
}

/** Whether a stored value is a rich text document, as long text field values are. */
export function isDocument(value: unknown): value is RichText {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { type?: unknown }).type === "doc" &&
    Array.isArray((value as { content?: unknown }).content)
  );
}

/**
 * History fields that aren't field changes for watchers (D10, C5): the item's creation, and status
 * moves made by a published workflow.
 */
const NOT_CHANGES: readonly HistoryField[] = ["created", "status-moved", "trashed"];

/**
 * The fields one save changed, as notices name them: a history field, or `custom-field:<id>` for
 * a custom field. In history order, each once.
 */
export function changedFields(entries: readonly { field: HistoryField; toValue: unknown; fromValue: unknown }[]): string[] {
  const fields: string[] = [];
  for (const entry of entries) {
    if (NOT_CHANGES.includes(entry.field)) continue;
    let key: string = entry.field;
    if (entry.field === "custom-field") {
      const value = (entry.toValue ?? entry.fromValue) as { fieldId?: unknown } | null;
      if (typeof value?.fieldId !== "string") continue;
      key = `custom-field:${value.fieldId}`;
    }
    if (!fields.includes(key)) fields.push(key);
  }
  return fields;
}

/** Two lists of changed fields as one, earlier first, each once, at most `MAX_FIELDS`. */
export function mergeFields(earlier: readonly string[], later: readonly string[]): string[] {
  return [...new Set([...earlier, ...later])].slice(0, MAX_FIELDS);
}

/**
 * Each person's reason, the most specific winning (D9): assigned, then mentioned, then what a
 * watcher hears of. The actor is never told of their own change.
 */
export function chooseReasons(input: {
  actorUserId: string | null;
  assigned?: string | null;
  mentioned?: readonly string[];
  watchers?: readonly { userId: string; state: "watching" | "muted" }[];
  watcherKind?: NotificationKind | null;
}): Map<string, NotificationKind> {
  const found = new Map<string, NotificationKind>();
  if (input.watcherKind) {
    for (const watch of input.watchers ?? []) {
      if (watch.state === "watching") found.set(watch.userId, input.watcherKind);
    }
  }
  for (const userId of input.mentioned ?? []) found.set(userId, "mentioned");
  if (input.assigned) found.set(input.assigned, "assigned");
  if (input.actorUserId) found.delete(input.actorUserId);
  return found;
}

/** The email choices that send a notice (D20). A grouped change is sent if any of its parts is chosen. */
export function emailChoicesFor(kind: NotificationKind, fields: readonly string[]): EmailChoice[] {
  switch (kind) {
    case "assigned":
    case "mentioned":
    case "commented":
      return [kind];
    case "changed": {
      const choices: EmailChoice[] = [];
      if (fields.includes("status")) choices.push("status");
      if (fields.some((field) => field !== "status")) choices.push("fields");
      return choices;
    }
    case "due_soon":
      return ["due"];
    case "sprint_started":
    case "sprint_completed":
      return ["sprints"];
    case "access_requested":
      return ["accessRequests"];
    case "restriction_removed":
      return ["restrictionRemoved"];
    // Assigned items count as an assignment; other changes as field changes (Phase 14 C5).
    case "bulk_changed":
      return fields.includes("assigned") ? ["assigned"] : ["fields"];
  }
}

export function wantsEmail(
  choices: Readonly<Record<EmailChoice, boolean>>,
  kind: NotificationKind,
  fields: readonly string[],
): boolean {
  return emailChoicesFor(kind, fields).some((choice) => choices[choice]);
}

const FIELD_NAMES: Record<Exclude<HistoryField, "created" | "status-moved" | "custom-field" | "trashed">, string> = {
  summary: "Summary",
  description: "Description",
  type: "Type",
  priority: "Priority",
  assignee: "Assignee",
  labels: "Labels",
  startDate: "Start date",
  dueDate: "Due date",
  estimate: "Estimate",
  restriction: "Restriction",
  status: "Status",
  resolution: "Resolution",
  sprint: "Sprint",
  parent: "Epic",
  link: "Links",
  attachment: "Attachments",
  "time-remaining": "Remaining time",
  "original-estimate": "Original estimate",
  components: "Components",
  fixVersions: "Fix versions",
  affectsVersions: "Affects versions",
  moved: "Project",
};

/** A changed field's name, a custom field's by its current name. Unknown ones read "A field". */
export function fieldName(key: string, customNames: Readonly<Record<string, string>>): string {
  if (key.startsWith("custom-field:")) return customNames[key.slice("custom-field:".length)] ?? "A custom field";
  return (FIELD_NAMES as Record<string, string>)[key] ?? "A field";
}

/** "Priority", "Priority and Labels", "Priority, Labels and Status", "Priority, Labels and 2 more". */
export function listNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  if (names.length <= 3) return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  return `${names.slice(0, 2).join(", ")} and ${names.length - 2} more`;
}

/** One line of text, whatever was typed. */
export function oneLine(value: string): string {
  return value.replace(/[\p{C}\s]+/gu, " ").trim();
}

/** Text cut to a length on a character boundary, with an ellipsis when cut. */
export function cut(value: string, length: number): string {
  const characters = [...value];
  return characters.length <= length ? value : `${characters.slice(0, length - 1).join("").trimEnd()}…`;
}

/** Whether a name is a time zone this server knows (C2, D25). */
export function isTimeZone(value: string): boolean {
  if (value === "UTC") return true;
  return Intl.supportedValuesOf("timeZone").includes(value);
}

/** Every time zone this server knows, UTC first. */
export function timeZones(): string[] {
  return ["UTC", ...Intl.supportedValuesOf("timeZone").filter((zone) => zone !== "UTC")];
}

/** The calendar day and hour at an instant in a time zone. */
export function localDayAndHour(now: Date, timeZone: string): { day: string; hour: number } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const part = (type: string) => parts.find((p) => p.type === type)!.value;
  return { day: `${part("year")}-${part("month")}-${part("day")}`, hour: Number(part("hour")) };
}

/** The next calendar day. */
export function nextDay(day: string): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

/**
 * The due date to remind about now (D12, C2): tomorrow in the organization's time zone, from 08:00
 * there. Before 08:00, none.
 */
export function dueDateToRemind(now: Date, timeZone: string): string | null {
  const { day, hour } = localDayAndHour(now, timeZone);
  return hour >= REMIND_HOUR ? nextDay(day) : null;
}
