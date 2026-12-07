import { z } from "zod";

/** Rules for dashboards and gadgets that need no database (Phase 16 D14 to D24). */

export const MAX_DASHBOARD_NAME = 100;
export const MAX_DASHBOARD_DESCRIPTION = 500;
/** D14. */
export const MAX_DASHBOARDS = 50;
export const MAX_GADGETS = 20;
export const LAYOUTS = [1, 2, 3] as const;
export type Layout = (typeof LAYOUTS)[number];
/** D24. */
export const MAX_NOTE = 2000;

/** Plain text on one line, 1 to 100 characters (D14). Null when it isn't a name. */
export function normalizeDashboardName(input: string): string | null {
  const name = input.trim();
  if (name.length === 0 || name.length > MAX_DASHBOARD_NAME || /\p{C}/u.test(name)) return null;
  return name;
}

/** Plain text with line breaks, up to 500 characters (D14). Null when it can't be one. */
export function normalizeDashboardDescription(input: string): string | null {
  const text = input.replace(/\r\n?/g, "\n").trim();
  if ([...text].length > MAX_DASHBOARD_DESCRIPTION || /[^\P{C}\n\t]/u.test(text)) return null;
  return text;
}

export const GADGET_TYPES = [
  "filter-results",
  "count-by-field",
  "assigned-to-me",
  "activity",
  "sprint-burndown",
  "created-vs-resolved",
  "text-note",
] as const;
export type GadgetType = (typeof GADGET_TYPES)[number];

export const GADGET_LABELS: Record<GadgetType, string> = {
  "filter-results": "Filter results",
  "count-by-field": "Count by field",
  "assigned-to-me": "Assigned to me",
  activity: "Activity",
  "sprint-burndown": "Sprint burndown",
  "created-vs-resolved": "Created vs resolved",
  "text-note": "Text note",
};

export const GADGET_HELP: Record<GadgetType, string> = {
  "filter-results": "Items from a project or a saved filter, as a short list.",
  "count-by-field": "How many items have each value of a field, as a pie or bars.",
  "assigned-to-me": "Your unresolved items, for whoever is looking.",
  activity: "Recent changes and comments on items in chosen projects or a filter.",
  "sprint-burndown": "The remaining work in a Scrum project's active sprint.",
  "created-vs-resolved": "Items created and resolved per day.",
  "text-note": "Plain text, such as a heading or a list of links.",
};

/** Where a gadget reads its items (D17): a project the viewer can browse, or a saved filter. */
export const sourceSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("project"), projectId: z.uuid() }),
  z.strictObject({ kind: z.literal("filter"), filterId: z.uuid() }),
]);
export type GadgetSource = z.infer<typeof sourceSchema>;

/** Up to 5 list columns (D19), checked against the list's columns where they are used. */
export const MAX_GADGET_COLUMNS = 5;
export const GADGET_ROWS = [5, 10, 20] as const;

/** Fields a count can group by (D20). A single-choice custom field is `field:<id>`. */
export const COUNT_FIELDS = [
  "project",
  "type",
  "status",
  "status category",
  "priority",
  "assignee",
  "reporter",
  "labels",
  "components",
  "fix version",
] as const;
export type CountField = (typeof COUNT_FIELDS)[number] | `field:${string}`;
export const COUNT_FIELD_LABELS: Record<(typeof COUNT_FIELDS)[number], string> = {
  project: "Project",
  type: "Type",
  status: "Status",
  "status category": "Status category",
  priority: "Priority",
  assignee: "Assignee",
  reporter: "Reporter",
  labels: "Labels",
  components: "Components",
  "fix version": "Fix versions",
};
const countField = z.union([
  z.enum(COUNT_FIELDS),
  z.string().regex(/^field:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i) as z.ZodType<`field:${string}`>,
]);
/** Most slices a pie shows, and bars a bar chart shows, before the rest fold into "Other" (D20). */
export const MAX_PIE_SLICES = 6;
export const MAX_BARS = 20;

/** Up to 10 projects for the activity gadget (D22). */
export const MAX_ACTIVITY_PROJECTS = 10;
export const ACTIVITY_FIRST = 20;
export const ACTIVITY_MAX = 100;
export const ASSIGNED_ROWS = 10;
export const CREATED_DAYS = [7, 30, 90] as const;

const rows = z.union([z.literal(5), z.literal(10), z.literal(20)]);
const days = z.union([z.literal(7), z.literal(30), z.literal(90)]);

/** Each gadget type's settings (D18): IDs, choices and the note text only. */
export const gadgetSettingsSchemas = {
  "filter-results": z.strictObject({
    source: sourceSchema,
    columns: z.array(z.string().max(60)).max(MAX_GADGET_COLUMNS),
    rows,
  }),
  "count-by-field": z.strictObject({
    source: sourceSchema,
    field: countField,
    chart: z.enum(["pie", "bar"]),
  }),
  "assigned-to-me": z.strictObject({}),
  activity: z.strictObject({
    source: z.discriminatedUnion("kind", [
      z.strictObject({
        kind: z.literal("projects"),
        projectIds: z.array(z.uuid()).min(1).max(MAX_ACTIVITY_PROJECTS),
      }),
      z.strictObject({ kind: z.literal("filter"), filterId: z.uuid() }),
    ]),
  }),
  "sprint-burndown": z.strictObject({
    projectId: z.uuid(),
    unit: z.enum(["estimate", "count"]),
  }),
  "created-vs-resolved": z.strictObject({ source: sourceSchema, days }),
  "text-note": z.strictObject({
    text: z.string().refine((text) => normalizeNote(text) !== null),
  }),
} satisfies Record<GadgetType, z.ZodType>;

export type GadgetSettings = { [T in GadgetType]: z.infer<(typeof gadgetSettingsSchemas)[T]> };
export type AnyGadget = { [T in GadgetType]: { type: T; settings: GadgetSettings[T] } }[GadgetType];

/** A gadget's type and settings, checked (D18). Null when either is wrong. */
export function parseGadget(type: string, settings: unknown): AnyGadget | null {
  if (!(GADGET_TYPES as readonly string[]).includes(type)) return null;
  const parsed = gadgetSettingsSchemas[type as GadgetType].safeParse(settings);
  if (!parsed.success) return null;
  const value = parsed.data as GadgetSettings[GadgetType];
  if (type === "text-note") {
    return { type, settings: { text: normalizeNote((value as GadgetSettings["text-note"]).text)! } };
  }
  return { type, settings: value } as AnyGadget;
}

/** Note text: line breaks kept, other control characters refused, 1 to 2,000 characters (D24). */
export function normalizeNote(input: string): string | null {
  const text = input.replace(/\r\n?/g, "\n").trim();
  const length = [...text].length;
  if (length === 0 || length > MAX_NOTE || /[^\P{C}\n\t]/u.test(text)) return null;
  return text;
}

export type NotePart = { kind: "text"; text: string } | { kind: "link"; href: string };

/**
 * Note text in parts, with `https` addresses as links (D24). Anything else, including `http`,
 * `javascript:` and addresses that don't parse, stays text.
 */
export function noteParts(text: string): NotePart[] {
  const parts: NotePart[] = [];
  let last = 0;
  for (const match of text.matchAll(/https:\/\/[^\s<>"'`]+/gi)) {
    let href = match[0];
    // Punctuation that ends a sentence isn't part of the address.
    while (/[.,;:!?)\]]$/.test(href)) href = href.slice(0, -1);
    let valid = false;
    try {
      valid = new URL(href).protocol === "https:";
    } catch {
      valid = false;
    }
    if (!valid) continue;
    const start = match.index;
    if (start > last) parts.push({ kind: "text", text: text.slice(last, start) });
    parts.push({ kind: "link", href });
    last = start + href.length;
  }
  if (last < text.length) parts.push({ kind: "text", text: text.slice(last) });
  return parts;
}

/** Where gadgets go when the layout narrows: columns past the new count fold into the last one. */
export function foldColumn(column: number, layout: Layout): number {
  return Math.min(Math.max(0, column), layout - 1);
}

/**
 * The order of gadgets after moving one (D16): to a column and a place in it, counted among the
 * others. Returns every gadget's column and position, numbered from 0 in each column.
 */
export function moveGadget<T extends { id: string; column: number; position: number }>(
  gadgets: readonly T[],
  id: string,
  to: { column: number; index: number },
): { id: string; column: number; position: number }[] {
  const moving = gadgets.find((gadget) => gadget.id === id);
  if (!moving) return gadgets.map(({ id: gid, column, position }) => ({ id: gid, column, position }));
  const columns = new Map<number, T[]>();
  for (const gadget of [...gadgets].sort((a, b) => a.column - b.column || a.position - b.position)) {
    if (gadget.id === id) continue;
    columns.set(gadget.column, [...(columns.get(gadget.column) ?? []), gadget]);
  }
  const target = columns.get(to.column) ?? [];
  target.splice(Math.min(Math.max(0, to.index), target.length), 0, moving);
  columns.set(to.column, target);
  return [...columns.entries()].flatMap(([column, list]) =>
    list.map((gadget, position) => ({ id: gadget.id, column, position })),
  );
}
