import { ContentError, parseRichText, type RichText } from "@/modules/work-items/content";

/**
 * Rules for custom fields that need no database (area 7, Phase 10): the types, their limits, and
 * how each value is checked and compared. The schema, commands and screens share them.
 */

/** The eleven types (7.1, Phase 10 D7). A field's type never changes (D2). */
export const FIELD_TYPES = [
  "short-text",
  "long-text",
  "number",
  "date",
  "date-time",
  "single-choice",
  "multiple-choice",
  "person",
  "people",
  "checkbox",
  "url",
] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

export const FIELD_TYPE_LABELS: Record<FieldType, string> = {
  "short-text": "Short text",
  "long-text": "Long text",
  number: "Number",
  date: "Date",
  "date-time": "Date and time",
  "single-choice": "Single choice",
  "multiple-choice": "Multiple choice",
  person: "Person",
  people: "People",
  checkbox: "Checkbox",
  url: "Address (URL)",
};

/** Types holding one row per value (D6). */
export const MULTI_VALUE_TYPES = ["multiple-choice", "people"] as const satisfies readonly FieldType[];
/** Types with options (D3). */
export const CHOICE_TYPES = ["single-choice", "multiple-choice"] as const satisfies readonly FieldType[];

export const isMultiValue = (type: FieldType) => (MULTI_VALUE_TYPES as readonly FieldType[]).includes(type);
export const hasOptions = (type: FieldType) => (CHOICE_TYPES as readonly FieldType[]).includes(type);
/** A checkbox is never empty, so it can't be required (D14). */
export const mayBeRequired = (type: FieldType) => type !== "checkbox";

/** Which typed column holds each type's value (D6). The schema's check uses the same map. */
export const VALUE_COLUMN: Record<FieldType, string> = {
  "short-text": "text_value",
  url: "text_value",
  "long-text": "rich_value",
  number: "number_value",
  date: "date_value",
  "date-time": "instant_value",
  "single-choice": "option_id",
  "multiple-choice": "option_id",
  person: "user_id",
  people: "user_id",
  checkbox: "boolean_value",
};

export const MAX_FIELD_NAME = 40;
export const MAX_FIELD_HELP = 200;
export const MAX_OPTION_NAME = 60;
/** D3, D5. */
export const MAX_OPTIONS = 100;
export const MAX_FIELDS = 200;
export const MAX_FIELDS_PER_TYPE = 50;
export const MAX_CARD_FIELDS = 3;
/** D7. */
export const MAX_SHORT_TEXT = 255;
export const MAX_URL = 2000;
export const MAX_CHOICES = 50;
export const MAX_PEOPLE = 20;

/** Plain text on one line, without control characters. */
const ONE_LINE = /^[^\p{C}]*$/u;

function oneLine(input: string, max: number): string | null {
  const text = input.trim();
  if (text.length === 0 || text.length > max || !ONE_LINE.test(text)) return null;
  return text;
}

export const normalizeFieldName = (input: string) => oneLine(input, MAX_FIELD_NAME);
export const normalizeOptionName = (input: string) => oneLine(input, MAX_OPTION_NAME);

/** Help text: plain, up to 200 characters, empty allowed; null when it isn't help text. */
export function normalizeFieldHelp(input: string): string | null {
  const text = input.trim();
  if (text === "") return "";
  return oneLine(text, MAX_FIELD_HELP);
}

/**
 * A value as the screens and commands pass it (D7). Null is empty for every type; a checkbox is
 * true or null.
 *
 * - short text, URL, single choice (an option ID), person (a user ID): a string;
 * - number: a canonical decimal string, such as "-12.5";
 * - date: `YYYY-MM-DD`; date and time: an ISO instant in UTC;
 * - long text: a rich text document;
 * - multiple choice and people: IDs, sorted.
 */
export type FieldValue = string | string[] | true | RichText | null;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A real calendar day, `YYYY-MM-DD`, or null. */
export function normalizeDay(input: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input)) return null;
  const date = new Date(`${input}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(input) ? input : null;
}

/**
 * A number: up to 12 digits before the point and 4 after, negative allowed (D7), as a canonical
 * string without leading zeros, trailing zeros or "-0". Undefined when it isn't one.
 */
export function normalizeNumber(input: string): string | undefined {
  const match = /^(-)?(\d{1,12})(?:\.(\d{1,4}))?$/.exec(input.trim());
  if (!match) return undefined;
  const whole = match[2].replace(/^0+(?=\d)/, "");
  const fraction = (match[3] ?? "").replace(/0+$/, "");
  const zero = /^0$/.test(whole) && fraction === "";
  return `${match[1] && !zero ? "-" : ""}${whole}${fraction ? `.${fraction}` : ""}`;
}

/**
 * An instant with a time zone or `Z`, as an ISO string in UTC, or undefined. A time without a zone
 * is refused: the browser sends the reader's own offset.
 */
export function normalizeInstant(input: string): string | undefined {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.test(input)) return undefined;
  const date = new Date(input);
  if (Number.isNaN(date.getTime())) return undefined;
  if (!normalizeDay(input.slice(0, 10))) return undefined;
  const year = date.getUTCFullYear();
  return year >= 1 && year <= 9999 ? date.toISOString() : undefined;
}

/** An `http` or `https` address up to 2,000 characters (D7), or undefined. */
export function normalizeUrl(input: string): string | undefined {
  const text = input.trim();
  if (text.length === 0 || text.length > MAX_URL || !ONE_LINE.test(text) || /\s/.test(text)) return undefined;
  try {
    const url = new URL(text);
    return url.protocol === "http:" || url.protocol === "https:" ? text : undefined;
  } catch {
    return undefined;
  }
}

function idList(input: unknown, max: number): string[] | undefined {
  if (!Array.isArray(input)) return undefined;
  if (!input.every((id) => typeof id === "string" && UUID.test(id))) return undefined;
  const ids = [...new Set((input as string[]).map((id) => id.toLowerCase()))].sort();
  return ids.length <= max ? ids : undefined;
}

/**
 * A value in its stored form, checked against its type (D7), or undefined when it isn't one. Null,
 * empty text and empty lists are null. Options and people are checked against the database apart.
 */
export function parseFieldValue(type: FieldType, input: unknown): FieldValue | undefined {
  if (input === null || input === undefined) return null;
  switch (type) {
    case "short-text": {
      if (typeof input !== "string") return undefined;
      if (input.trim() === "") return null;
      return oneLine(input, MAX_SHORT_TEXT) ?? undefined;
    }
    case "url": {
      if (typeof input !== "string") return undefined;
      return input.trim() === "" ? null : normalizeUrl(input);
    }
    case "long-text": {
      try {
        return parseRichText(input);
      } catch (error) {
        if (error instanceof ContentError) return undefined;
        throw error;
      }
    }
    case "number": {
      if (typeof input === "number") return Number.isFinite(input) ? normalizeNumber(String(input)) : undefined;
      if (typeof input !== "string") return undefined;
      return input.trim() === "" ? null : normalizeNumber(input);
    }
    case "date": {
      if (typeof input !== "string") return undefined;
      return input === "" ? null : (normalizeDay(input) ?? undefined);
    }
    case "date-time": {
      if (typeof input !== "string") return undefined;
      return input === "" ? null : normalizeInstant(input);
    }
    case "single-choice":
    case "person": {
      if (typeof input !== "string") return undefined;
      if (input === "") return null;
      return UUID.test(input) ? input.toLowerCase() : undefined;
    }
    case "multiple-choice":
    case "people": {
      const ids = idList(input, type === "people" ? MAX_PEOPLE : MAX_CHOICES);
      if (ids === undefined) return undefined;
      return ids.length === 0 ? null : ids;
    }
    case "checkbox": {
      if (typeof input !== "boolean") return undefined;
      return input ? true : null;
    }
  }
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
 * Whether the value a browser last showed is still the current one (2.9, D9). Lists compare as
 * sets; a checkbox's false is its empty value; instants compare as moments.
 */
export function sameValue(type: FieldType, shown: unknown, current: FieldValue): boolean {
  const fold = (value: unknown): unknown => {
    if (value === undefined || value === false || value === "") return null;
    if (Array.isArray(value)) return value.length === 0 ? null : [...value].map(String).sort();
    if (type === "date-time" && typeof value === "string") {
      const time = new Date(value).getTime();
      return Number.isNaN(time) ? value : time;
    }
    if (type === "number" && typeof value === "string") return normalizeNumber(value) ?? value;
    return value;
  };
  return JSON.stringify(sortKeys(fold(shown))) === JSON.stringify(sortKeys(fold(current)));
}

export type ActiveField = {
  id: string;
  name: string;
  type: FieldType;
  help: string;
  required: boolean;
};

/** Required fields among those given that have no value (7.3, D14). */
export function missingRequired(
  fields: readonly Pick<ActiveField, "id" | "type" | "required">[],
  values: Readonly<Record<string, FieldValue | undefined>>,
): string[] {
  return fields
    .filter((field) => field.required && mayBeRequired(field.type))
    .filter((field) => (values[field.id] ?? null) === null)
    .map((field) => field.id);
}

/** A field's setup on one item type, in order (D12). Checked before it is saved. */
export type TypeFieldSetup = { fieldId: string; required: boolean }[];

/** Why a type's setup can't be saved, or null. */
export function checkTypeSetup(
  setup: TypeFieldSetup,
  fields: ReadonlyMap<string, { type: FieldType; retired: boolean }>,
): "duplicate" | "too-many" | "unknown" | "checkbox-required" | null {
  if (setup.length > MAX_FIELDS_PER_TYPE) return "too-many";
  if (new Set(setup.map((entry) => entry.fieldId)).size !== setup.length) return "duplicate";
  for (const entry of setup) {
    const field = fields.get(entry.fieldId);
    if (!field || field.retired) return "unknown";
    if (entry.required && !mayBeRequired(field.type)) return "checkbox-required";
  }
  return null;
}

/** Card text for a value (D16): one short line, or null for nothing shown. */
export function cardText(
  type: FieldType,
  value: FieldValue,
  names: { options: Readonly<Record<string, string>>; people: Readonly<Record<string, string>> },
): string | null {
  if (value === null) return null;
  switch (type) {
    case "checkbox":
      return "Yes";
    case "long-text":
      return plainText(value as RichText) || null;
    case "single-choice":
      return names.options[value as string] ?? null;
    case "multiple-choice":
      return (value as string[]).map((id) => names.options[id]).filter(Boolean).join(", ") || null;
    case "person":
      return names.people[value as string] ?? null;
    case "people":
      return (value as string[]).map((id) => names.people[id]).filter(Boolean).join(", ") || null;
    default:
      return String(value);
  }
}

/** The words of a document on one line, for cards and history. */
export function plainText(doc: RichText): string {
  const words: string[] = [];
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) value.forEach(visit);
    else if (value && typeof value === "object") {
      const node = value as { type?: string; text?: string; content?: unknown };
      if (node.type === "text" && node.text) words.push(node.text);
      visit(node.content);
    }
  };
  visit(doc.content);
  return words.join(" ").replace(/\s+/g, " ").trim();
}
