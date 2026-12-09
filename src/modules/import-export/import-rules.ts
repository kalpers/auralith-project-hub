/**
 * Rules for CSV import (17.2, Phase 19 D8 to D19) that need no database: limits, the fields a column
 * can fill, and the messages for each problem. Problems carry a code, a row and a column, never
 * the cell's value (D20).
 */

export const IMPORT_MAX_ROWS = 5000;
export const IMPORT_MAX_BYTES = 5 * 1024 * 1024;
export const IMPORT_MAX_COLUMNS = 100;
export const IMPORT_MAX_CELL = 32 * 1024;
export const IMPORT_BATCH = 100;
/** Problems shown on the preview (D14). */
export const IMPORT_PROBLEMS_SHOWN = 200;
/** An unstarted upload is removed after a day; the failed-rows file after a week (C6, D19). */
export const IMPORT_UPLOAD_HOURS = 24;
export const IMPORT_RESULT_DAYS = 7;

export const IMPORT_STATES = ["uploaded", "checking", "checked", "running", "done", "cancelled", "failed"] as const;
export type ImportState = (typeof IMPORT_STATES)[number];

/** What a column may fill (D10). `field:<id>` fills a custom field. */
export const IMPORT_FIELDS = [
  "summary",
  "type",
  "priority",
  "status",
  "assignee",
  "labels",
  "due",
  "start",
  "estimate",
  "parent",
  "description",
  "components",
  "fix versions",
] as const;
export type ImportField = (typeof IMPORT_FIELDS)[number];

export const IMPORT_FIELD_LABELS: Record<ImportField, string> = {
  summary: "Summary",
  type: "Type",
  priority: "Priority",
  status: "Status",
  assignee: "Assignee (email or name)",
  labels: "Labels",
  due: "Due date",
  start: "Start date",
  estimate: "Estimate",
  parent: "Parent (item key or row:N)",
  description: "Description (plain text)",
  components: "Components",
  "fix versions": "Fix versions",
};

/** Column header words that map to a field without being asked (D9). */
const GUESSES: Record<string, ImportField> = {
  summary: "summary",
  title: "summary",
  type: "type",
  "issue type": "type",
  "item type": "type",
  priority: "priority",
  status: "status",
  assignee: "assignee",
  labels: "labels",
  label: "labels",
  due: "due",
  "due date": "due",
  start: "start",
  "start date": "start",
  estimate: "estimate",
  parent: "parent",
  description: "description",
  components: "components",
  component: "components",
  "fix versions": "fix versions",
  "fix version": "fix versions",
};

export function guessField(header: string): ImportField | null {
  return GUESSES[header.trim().toLowerCase()] ?? null;
}

/** Column index (as text) to what it fills; a custom field is `field:<id>`. */
export type ImportMapping = Record<string, string>;

export const PROBLEM_MESSAGES = {
  "missing-summary": "The summary is empty or too long.",
  "unknown-type": "No such item type in this project.",
  "unknown-priority": "No such priority.",
  "unknown-status": "No such status in this project's workflow.",
  "status-not-allowed": "This status can't be set on a new item. Leave it empty to start in the first status.",
  "unknown-person": "No active person matches this.",
  "ambiguous-person": "More than one person matches this. Use their email address.",
  "bad-labels": "Labels may hold letters, numbers, dashes and underscores, up to 20.",
  "bad-date": "Use a real date written as YYYY-MM-DD.",
  "dates-out-of-order": "The start date is after the due date.",
  "bad-estimate": "The estimate must be a number.",
  "bad-parent": "The parent is missing, not viewable, of the wrong kind, or in a later row.",
  "bad-description": "The description can't be stored as text.",
  "unknown-component": "No such component in this project.",
  "unknown-version": "No such version in this project.",
  "bad-field": "This value does not fit the custom field.",
  rejected: "The row was refused by the rules for new items, for example a required field is empty.",
  "no-access": "You can no longer create items here.",
} as const;
export type ProblemCode = keyof typeof PROBLEM_MESSAGES;

/** The cell's text as a description document: paragraphs split on blank lines, line breaks kept. */
export function textToDocument(text: string) {
  const paragraphs = text
    .replaceAll("\r\n", "\n")
    .replaceAll("\r", "\n")
    .split(/\n{2,}/)
    .map((part) => part.trim())
    .filter((part) => part !== "");
  return {
    type: "doc" as const,
    content: paragraphs.map((paragraph) => ({
      type: "paragraph" as const,
      content: paragraph.split("\n").flatMap((line, index) => [
        ...(index > 0 ? [{ type: "hardBreak" as const }] : []),
        ...(line === "" ? [] : [{ type: "text" as const, text: line }]),
      ]),
    })),
  };
}

/** A parent cell: an item key, or `row:N` for a data row of the same file (D13). */
export function parseParentCell(text: string): { kind: "key"; key: string } | { kind: "row"; row: number } | null {
  const value = text.trim();
  const row = /^row:(\d{1,5})$/i.exec(value);
  if (row) return { kind: "row", row: Number(row[1]) };
  return /^[A-Za-z]{2,10}-\d{1,9}$/.test(value) ? { kind: "key", key: value.toUpperCase() } : null;
}

/** Splits a list cell on semicolons (or commas for labels), dropping empties. */
export function splitList(text: string, separators = /;/): string[] {
  return text.split(separators).map((part) => part.trim()).filter((part) => part !== "");
}
