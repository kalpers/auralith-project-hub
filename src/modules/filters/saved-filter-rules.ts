import { z } from "zod";

/** Rules for saved filters, quick filters and bulk edits that need no database (Phase 14). */

export const MAX_FILTER_NAME = 100;
/** D20. */
export const MAX_SAVED_FILTERS = 200;
/** D21: groups, SBUs and projects together. */
export const MAX_SHARES = 50;
/** D22. */
export const MAX_QUICK_FILTERS = 6;

/** Plain text on one line, 1 to 100 characters (D20). Null when it isn't a name. */
export function normalizeFilterName(input: string): string | null {
  const name = input.trim();
  if (name.length === 0 || name.length > MAX_FILTER_NAME || /\p{C}/u.test(name)) return null;
  return name;
}

/** List paging (D17). */
export const RESULTS_PER_PAGE = 50;
export const MAX_RESULTS = 10_000;

/** Bulk edit (8.6, D25 to D29). */
export const MAX_BULK_ITEMS = 1000;
export const BULK_BATCH = 100;
export const MAX_BULK_CHANGES = 10;

export const BULK_OUTCOMES = ["pending", "changed", "skipped"] as const;
export type BulkOutcome = (typeof BULK_OUTCOMES)[number];

/** Why an item was left alone (D28). */
export const BULK_SKIP_REASONS = [
  "no-access",
  "not-allowed",
  "no-transition",
  "required-fields",
  "invalid-value",
  "sprint-full",
  // Subtasks follow their parent's versions (Phase 15 D11, D24).
  "subtask-versions",
] as const;
export type BulkSkipReason = (typeof BULK_SKIP_REASONS)[number];

export const BULK_SKIP_LABELS: Record<BulkSkipReason, string> = {
  "no-access": "You can no longer view it",
  "not-allowed": "You don't have permission to change it",
  "no-transition": "Its workflow has no transition to that status from its current one",
  "required-fields": "The transition needs fields it doesn't have",
  "invalid-value": "The value doesn't apply to it",
  "sprint-full": "The sprint is full",
  "subtask-versions": "Subtasks follow their parent's versions",
};

const id = z.uuid();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const labels = z.array(z.string().min(1).max(50)).min(1).max(20);
/** Components or versions to add or remove, all of one project (Phase 15 D24). */
const idList = z.array(id).min(1).max(20);

/** One change in a bulk edit (D26). Values are checked against each item when it is changed. */
export const bulkChangeSchema = z.discriminatedUnion("field", [
  z.strictObject({ field: z.literal("assignee"), value: id.nullable() }),
  z.strictObject({ field: z.literal("priority"), value: id }),
  z.strictObject({ field: z.literal("labels-add"), value: labels }),
  z.strictObject({ field: z.literal("labels-remove"), value: labels }),
  z.strictObject({ field: z.literal("dueDate"), value: day.nullable() }),
  z.strictObject({ field: z.literal("startDate"), value: day.nullable() }),
  z.strictObject({ field: z.literal("sprint"), value: id.nullable() }),
  z.strictObject({ field: z.literal("components-add"), value: idList }),
  z.strictObject({ field: z.literal("components-remove"), value: idList }),
  z.strictObject({ field: z.literal("fixVersions-add"), value: idList }),
  z.strictObject({ field: z.literal("fixVersions-remove"), value: idList }),
  z.strictObject({ field: z.literal("affectsVersions-add"), value: idList }),
  z.strictObject({ field: z.literal("affectsVersions-remove"), value: idList }),
  z.strictObject({
    field: z.literal("custom"),
    fieldId: id,
    // Long text isn't offered (D26): its values are rich text.
    value: z.union([z.string().max(2000), z.array(id).max(50), z.literal(true), z.null()]),
  }),
  z.strictObject({ field: z.literal("transition"), toStatusId: id, resolutionId: id.nullable() }),
]);
export type BulkChange = z.infer<typeof bulkChangeSchema>;

const changeKey = (change: BulkChange) => (change.field === "custom" ? `custom:${change.fieldId}` : change.field);

/**
 * The changes of one bulk edit, checked and in the order they apply: fields first, then the
 * transition, so a transition's required fields can be filled by the same edit. Null when they
 * can't make one: none, more than ten, or a field twice.
 */
export function orderBulkChanges(input: unknown): BulkChange[] | null {
  const parsed = z.array(bulkChangeSchema).min(1).max(MAX_BULK_CHANGES).safeParse(input);
  if (!parsed.success) return null;
  const keys = parsed.data.map(changeKey);
  if (new Set(keys).size !== keys.length) return null;
  // Nothing is added and removed by the same edit.
  for (const list of LIST_FIELDS) {
    const add = parsed.data.find((c) => c.field === `${list}-add`);
    const remove = parsed.data.find((c) => c.field === `${list}-remove`);
    if (!add || !remove) continue;
    const values = (change: BulkChange) => (change as { value: string[] }).value;
    const added = new Set(values(add).map((value) => value.toLowerCase()));
    if (values(remove).some((value) => added.has(value.toLowerCase()))) return null;
  }
  return [...parsed.data.filter((c) => c.field !== "transition"), ...parsed.data.filter((c) => c.field === "transition")];
}

/** Labels after adding and removing, keeping each label's first spelling and the item's order. */
export function changedLabels(current: readonly string[], add: readonly string[], remove: readonly string[]): string[] {
  const removed = new Set(remove.map((label) => label.toLowerCase()));
  const result = current.filter((label) => !removed.has(label.toLowerCase()));
  for (const label of add) {
    if (!result.some((existing) => existing.toLowerCase() === label.toLowerCase())) result.push(label);
  }
  return result;
}

/** Lists a bulk edit adds to and removes from (D26; components and versions, Phase 15 D24). */
export const LIST_FIELDS = ["labels", "components", "fixVersions", "affectsVersions"] as const;
export type ListField = (typeof LIST_FIELDS)[number];

/** The field names a bulk edit changes, for its notice and audit (C5). */
export type BulkFieldName = Exclude<BulkChange["field"], `${ListField}-add` | `${ListField}-remove`> | ListField;

export const BULK_FIELD_NAMES = [
  "assignee",
  "priority",
  "labels",
  "dueDate",
  "startDate",
  "sprint",
  "components",
  "fixVersions",
  "affectsVersions",
  "custom",
  "transition",
] as const satisfies readonly BulkFieldName[];

export function bulkFieldNames(changes: readonly BulkChange[]): BulkFieldName[] {
  return [...new Set(changes.map((change) => change.field.replace(/-(add|remove)$/, "") as BulkFieldName))];
}
