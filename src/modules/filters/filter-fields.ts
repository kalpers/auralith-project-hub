import { normalizeNumber, type FieldType } from "@/modules/fields/field-rules";
import { normalizeDueDate, parseItemKey, type ItemKey } from "@/modules/work-items/item-rules";
import type { StatusCategory } from "@/modules/workflows/workflow-rules";

import {
  closest,
  conditionsOf,
  FilterError,
  type Condition,
  type FieldName,
  type FilterNode,
  type FilterValue,
  type Operator,
  type ParsedFilter,
  type Span,
} from "./filter-language";

/**
 * The fields of the filter language and what each accepts (Phase 14 D2 to D4), and the check that
 * turns a parsed filter into typed conditions. Pure: names of projects, statuses, people and other
 * things in the database are looked up later, among what the reader may see (D6).
 */

export const STANDARD_FIELDS = [
  "project",
  "key",
  "type",
  "status",
  "status category",
  "resolution",
  "priority",
  "assignee",
  "reporter",
  "watcher",
  "label",
  "sprint",
  "component",
  "fix version",
  "affects version",
  "parent",
  "epic",
  "linked",
  "restricted",
  "estimate",
  "due",
  "start",
  "created",
  "updated",
  "summary",
  "description",
  "comment",
  "text",
] as const;
export type StandardField = (typeof STANDARD_FIELDS)[number];

/** What a field's values are. Names are looked up in the database; the rest are read here. */
export type ValueKind =
  | "project"
  | "key"
  | "type"
  | "status"
  | "category"
  | "resolution"
  | "priority"
  | "person"
  | "label"
  | "sprint"
  | "component"
  | "version"
  | "item"
  | "boolean"
  | "number"
  | "date"
  | "instant"
  | "words"
  | "text"
  | "option"
  | "none";

const EQUALS: Operator[] = ["=", "!=", "in", "not in"];
const EMPTY: Operator[] = ["is empty", "is not empty"];
const COMPARE: Operator[] = ["<", "<=", ">", ">="];
const CONTAINS: Operator[] = ["~", "!~"];

export type FieldDefinition = {
  label: string;
  kind: ValueKind;
  operators: readonly Operator[];
  sortable: boolean;
  /** Offered as a list column (D16). */
  column: boolean;
};

export const FIELD_DEFINITIONS: Record<StandardField, FieldDefinition> = {
  project: { label: "Project", kind: "project", operators: EQUALS, sortable: true, column: true },
  key: { label: "Key", kind: "key", operators: EQUALS, sortable: true, column: true },
  type: { label: "Type", kind: "type", operators: EQUALS, sortable: true, column: true },
  status: { label: "Status", kind: "status", operators: EQUALS, sortable: true, column: true },
  "status category": { label: "Status category", kind: "category", operators: EQUALS, sortable: true, column: false },
  resolution: { label: "Resolution", kind: "resolution", operators: [...EQUALS, ...EMPTY], sortable: true, column: true },
  priority: { label: "Priority", kind: "priority", operators: EQUALS, sortable: true, column: true },
  assignee: { label: "Assignee", kind: "person", operators: [...EQUALS, ...EMPTY], sortable: true, column: true },
  reporter: { label: "Reporter", kind: "person", operators: EQUALS, sortable: true, column: true },
  watcher: { label: "Watcher", kind: "person", operators: EQUALS, sortable: false, column: false },
  label: { label: "Labels", kind: "label", operators: [...EQUALS, ...EMPTY], sortable: false, column: true },
  sprint: { label: "Sprint", kind: "sprint", operators: [...EQUALS, ...EMPTY], sortable: true, column: true },
  // Phase 15 D21, D22: lists on each item, so not sortable.
  component: { label: "Components", kind: "component", operators: [...EQUALS, ...EMPTY], sortable: false, column: true },
  "fix version": { label: "Fix versions", kind: "version", operators: [...EQUALS, ...EMPTY], sortable: false, column: true },
  "affects version": { label: "Affects versions", kind: "version", operators: [...EQUALS, ...EMPTY], sortable: false, column: true },
  parent: { label: "Parent", kind: "item", operators: [...EQUALS, ...EMPTY], sortable: false, column: true },
  epic: { label: "Epic", kind: "item", operators: [...EQUALS, ...EMPTY], sortable: false, column: true },
  linked: { label: "Linked item", kind: "item", operators: [...EQUALS, ...EMPTY], sortable: false, column: false },
  restricted: { label: "Restricted", kind: "boolean", operators: ["="], sortable: false, column: true },
  estimate: { label: "Estimate", kind: "number", operators: ["=", "!=", ...COMPARE, ...EMPTY], sortable: true, column: true },
  due: { label: "Due", kind: "date", operators: ["=", "!=", ...COMPARE, ...EMPTY], sortable: true, column: true },
  start: { label: "Start", kind: "date", operators: ["=", "!=", ...COMPARE, ...EMPTY], sortable: true, column: true },
  created: { label: "Created", kind: "instant", operators: ["=", "!=", ...COMPARE], sortable: true, column: true },
  updated: { label: "Updated", kind: "instant", operators: ["=", "!=", ...COMPARE], sortable: true, column: true },
  summary: { label: "Summary", kind: "words", operators: CONTAINS, sortable: true, column: true },
  description: { label: "Description", kind: "words", operators: [...CONTAINS, ...EMPTY], sortable: false, column: false },
  comment: { label: "Comments", kind: "words", operators: CONTAINS, sortable: false, column: false },
  text: { label: "Text", kind: "words", operators: CONTAINS, sortable: false, column: false },
};

/** A custom field's operators and values by its type (7.4, D2, D3). */
export function customFieldDefinition(name: string, type: FieldType): FieldDefinition {
  switch (type) {
    case "short-text":
    case "url":
      return { label: name, kind: "text", operators: [...EQUALS, ...CONTAINS, ...EMPTY], sortable: true, column: true };
    case "long-text":
      // Rich text doesn't fit a cell or a comparison (D9, D16).
      return { label: name, kind: "none", operators: EMPTY, sortable: false, column: false };
    case "number":
      return { label: name, kind: "number", operators: ["=", "!=", ...COMPARE, ...EMPTY], sortable: true, column: true };
    case "date":
      return { label: name, kind: "date", operators: ["=", "!=", ...COMPARE, ...EMPTY], sortable: true, column: true };
    case "date-time":
      return { label: name, kind: "instant", operators: ["=", "!=", ...COMPARE, ...EMPTY], sortable: true, column: true };
    case "single-choice":
      return { label: name, kind: "option", operators: [...EQUALS, ...EMPTY], sortable: true, column: true };
    case "multiple-choice":
      return { label: name, kind: "option", operators: [...EQUALS, ...EMPTY], sortable: false, column: true };
    case "person":
      return { label: name, kind: "person", operators: [...EQUALS, ...EMPTY], sortable: true, column: true };
    case "people":
      return { label: name, kind: "person", operators: [...EQUALS, ...EMPTY], sortable: false, column: true };
    case "checkbox":
      return { label: name, kind: "boolean", operators: ["="], sortable: true, column: true };
  }
}

/** The organization's custom fields that filters may name: not retired. */
export type CustomFieldInfo = { id: string; name: string; type: FieldType };

export type ResolvedField =
  | { kind: "standard"; id: StandardField; definition: FieldDefinition }
  | { kind: "custom"; id: string; name: string; type: FieldType; definition: FieldDefinition };

export const SPRINT_STATES = ["active", "planned", "completed"] as const;
export type SprintStateValue = (typeof SPRINT_STATES)[number];

/** Versions by state (Phase 15 D21): released includes archived ones, which were released. */
export const VERSION_STATE_VALUES = ["released", "unreleased"] as const;
export type VersionStateValue = (typeof VERSION_STATE_VALUES)[number];

export type CheckedValue = Span &
  (
    | { kind: "day"; day: string }
    | { kind: "number"; value: string }
    | { kind: "boolean"; value: boolean }
    | { kind: "category"; value: StatusCategory }
    | { kind: "key"; key: ItemKey; text: string }
    | { kind: "me" }
    | { kind: "sprint-state"; value: SprintStateValue }
    | { kind: "version-state"; value: VersionStateValue }
    /** A name to look up: a project, type, status, person, option and so on. */
    | { kind: "name"; text: string }
    /** Words for full-text search, or text for a short text field. */
    | { kind: "words"; text: string }
  );

export type CheckedCondition = Span & {
  kind: "condition";
  field: ResolvedField;
  operator: Operator;
  values: CheckedValue[];
};
export type CheckedNode =
  | CheckedCondition
  | { kind: "and" | "or"; items: CheckedNode[] }
  | { kind: "not"; item: CheckedNode };
export type CheckedSort = { field: ResolvedField; descending: boolean };
export type CheckedFilter = { where: CheckedNode | null; orderBy: CheckedSort[] };

export const MAX_WORDS = 200;
const MAX_RELATIVE_DAYS = 36500;

/**
 * A date as `YYYY-MM-DD`: a day, `today`, or days or weeks from today such as `-7d` and `+2w`, in
 * the organization's time zone (D4). Null when it isn't one.
 */
export function parseDayValue(text: string, today: string): string | null {
  const value = text.trim().toLowerCase();
  if (value === "today") return today;
  const relative = /^([+-])(\d{1,5})([dw])$/.exec(value);
  if (relative) {
    const days = Number(relative[2]) * (relative[3] === "w" ? 7 : 1);
    if (days > MAX_RELATIVE_DAYS) return null;
    const date = new Date(`${today}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() + (relative[1] === "-" ? -days : days));
    const day = date.toISOString().slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : null;
  }
  return normalizeDueDate(value);
}

const CATEGORY_WORDS: Record<string, StatusCategory> = {
  "to do": "todo",
  todo: "todo",
  "in progress": "in_progress",
  in_progress: "in_progress",
  "in-progress": "in_progress",
  done: "done",
};

export const CATEGORY_VALUES = ["to do", "in progress", "done"] as const;

function fail(message: string, span: Span): never {
  throw new FilterError(message, span.start, Math.max(span.end, span.start + 1));
}

/** Finds a field by name: standard first unless quoted, then custom (D2). */
export function resolveField(field: FieldName, custom: readonly CustomFieldInfo[]): ResolvedField {
  const standard = (STANDARD_FIELDS as readonly string[]).find((id) => id === field.name.toLowerCase()) as
    | StandardField
    | undefined;
  const customField = custom.find((candidate) => candidate.name.toLowerCase() === field.name.toLowerCase());
  const asStandard = standard && { kind: "standard" as const, id: standard, definition: FIELD_DEFINITIONS[standard] };
  const asCustom = customField && {
    kind: "custom" as const,
    id: customField.id,
    name: customField.name,
    type: customField.type,
    definition: customFieldDefinition(customField.name, customField.type),
  };
  const found = field.quoted ? (asCustom ?? asStandard) : (asStandard ?? asCustom);
  if (found) return found;
  const suggestion = closest(field.name, [...STANDARD_FIELDS, ...custom.map((candidate) => candidate.name)]);
  fail(
    `Unknown field "${field.name}".${suggestion ? ` Did you mean ${suggestion.includes(" ") && custom.some((c) => c.name === suggestion) ? `"${suggestion}"` : suggestion}?` : ""}`,
    field,
  );
}

function checkValue(field: ResolvedField, value: FilterValue, today: string): CheckedValue {
  const span = { start: value.start, end: value.end };
  const text = value.text;
  const word = value.quoted ? null : text.toLowerCase();
  const label = field.definition.label;
  switch (field.definition.kind) {
    case "date":
    case "instant": {
      const day = parseDayValue(text, today);
      if (!day) fail(`${label} needs a date such as 2026-12-31, today or -7d.`, value);
      return { ...span, kind: "day", day };
    }
    case "number": {
      const number = normalizeNumber(text);
      if (number === undefined) fail(`${label} needs a number.`, value);
      return { ...span, kind: "number", value: number };
    }
    case "boolean": {
      const lower = text.toLowerCase();
      if (["yes", "true"].includes(lower)) return { ...span, kind: "boolean", value: true };
      if (["no", "false"].includes(lower)) return { ...span, kind: "boolean", value: false };
      return fail(`${label} is yes or no.`, value);
    }
    case "category": {
      const category = CATEGORY_WORDS[text.toLowerCase()];
      if (!category) fail(`Status category is "to do", "in progress" or done.`, value);
      return { ...span, kind: "category", value: category };
    }
    case "key":
    case "item": {
      const key = parseItemKey(text);
      if (!key) fail(`"${text}" isn't an item key such as WEB-12.`, value);
      return { ...span, kind: "key", key, text: `${key.projectKey}-${key.number}` };
    }
    case "person":
      if (word === "me") return { ...span, kind: "me" };
      if (text.trim() === "") fail(`${label} needs a person's name or email.`, value);
      return { ...span, kind: "name", text: text.trim() };
    case "sprint":
      if (word && (SPRINT_STATES as readonly string[]).includes(word)) {
        return { ...span, kind: "sprint-state", value: word as SprintStateValue };
      }
      if (text.trim() === "") fail("Sprint needs a name, active, planned or completed.", value);
      return { ...span, kind: "name", text: text.trim() };
    case "version":
      if (word && (VERSION_STATE_VALUES as readonly string[]).includes(word)) {
        return { ...span, kind: "version-state", value: word as VersionStateValue };
      }
      if (text.trim() === "") fail(`${label} needs a version name, released or unreleased.`, value);
      return { ...span, kind: "name", text: text.trim() };
    case "words":
    case "text": {
      const words = text.trim();
      if (words === "") fail(`Type words to look for in ${label.toLowerCase()}.`, value);
      if ([...words].length > MAX_WORDS) fail(`Look for up to ${MAX_WORDS} characters at a time.`, value);
      return { ...span, kind: "words", text: words };
    }
    default:
      if (text.trim() === "") fail(`${label} needs a value.`, value);
      return { ...span, kind: "name", text: text.trim() };
  }
}

function checkCondition(condition: Condition, custom: readonly CustomFieldInfo[], today: string): CheckedCondition {
  const field = resolveField(condition.field, custom);
  const { operators, label } = field.definition;
  if (!operators.includes(condition.operator)) {
    fail(
      `${label} can't use ${condition.operator}. It takes ${operators.join(", ")}.`,
      condition,
    );
  }
  // Text search words are a value of their own, even in a list.
  const values = condition.values.map((value) => checkValue(field, value, today));
  return { kind: "condition", field, operator: condition.operator, values, start: condition.start, end: condition.end };
}

function checkNode(node: FilterNode, custom: readonly CustomFieldInfo[], today: string): CheckedNode {
  switch (node.kind) {
    case "condition":
      return checkCondition(node, custom, today);
    case "not":
      return { kind: "not", item: checkNode(node.item, custom, today) };
    default:
      return { kind: node.kind, items: node.items.map((item) => checkNode(item, custom, today)) };
  }
}

/**
 * Checks a parsed filter against the field table: known fields, the operators each takes, and
 * values of the right form. `today` is the organization's day, for relative dates (D4).
 */
export function checkFilter(
  parsed: ParsedFilter,
  custom: readonly CustomFieldInfo[],
  today: string,
): CheckedFilter {
  const orderBy = parsed.orderBy.map((term) => {
    const field = resolveField(term.field, custom);
    if (!field.definition.sortable) fail(`Lists can't be sorted by ${field.definition.label}.`, term.field);
    return { field, descending: term.descending };
  });
  return { where: parsed.where ? checkNode(parsed.where, custom, today) : null, orderBy };
}

/** Every checked condition, in order. */
export function checkedConditions(node: CheckedNode | null): CheckedCondition[] {
  if (!node) return [];
  if (node.kind === "condition") return [node];
  if (node.kind === "not") return checkedConditions(node.item);
  return node.items.flatMap(checkedConditions);
}

/** Whether a filter searches text, so its results are ranked by relevance (D8). */
export function searchesText(parsed: ParsedFilter): boolean {
  return conditionsOf(parsed.where).some((condition) => condition.operator === "~");
}

/** A list column: a standard field or a custom field by ID (D16). */
export type ColumnId = StandardField | `field:${string}`;

export const DEFAULT_COLUMNS: readonly ColumnId[] = ["key", "type", "summary", "status", "priority", "assignee", "updated"];
export const MAX_COLUMNS = 20;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Columns from an address or a saved filter: known, offered as columns, no repeats, at most 20. */
export function parseColumns(input: string | readonly string[] | null | undefined): ColumnId[] {
  const raw = typeof input === "string" ? input.split(",") : (input ?? []);
  const columns: ColumnId[] = [];
  for (const entry of raw) {
    const value = entry.trim();
    const standard = (STANDARD_FIELDS as readonly string[]).includes(value) && FIELD_DEFINITIONS[value as StandardField].column;
    const custom = value.startsWith("field:") && UUID.test(value.slice(6));
    if ((standard || custom) && !columns.includes(value as ColumnId)) columns.push(value as ColumnId);
    if (columns.length === MAX_COLUMNS) break;
  }
  return columns.length > 0 ? columns : [...DEFAULT_COLUMNS];
}
