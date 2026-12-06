"use client";

import { Plus, Search, Trash2 } from "lucide-react";
import { useId, useMemo, useState } from "react";

import { buttonClass } from "@/components/button-kinds";
import { inputClass } from "@/components/fields";
import type { FieldType } from "@/modules/fields/field-rules";
import {
  CATEGORY_VALUES,
  customFieldDefinition,
  FIELD_DEFINITIONS,
  SPRINT_STATES,
  STANDARD_FIELDS,
  VERSION_STATE_VALUES,
  type ValueKind,
} from "@/modules/filters/filter-fields";
import {
  builderConditions,
  formatCondition,
  formatOrderBy,
  parseFilter,
  type Operator,
  type ParsedFilter,
  type SortTerm,
} from "@/modules/filters/filter-language";

export type FilterOptions = {
  projects: { key: string; name: string }[];
  /** Names in projects the reader can browse (Phase 15 D23). */
  components: string[];
  versions: string[];
  statuses: string[];
  types: string[];
  priorities: string[];
  resolutions: string[];
  customFields: { id: string; name: string; type: FieldType }[];
};

export type FilterProblemView = { message: string; line: number; column: number } | null;

type BuilderField = { name: string; label: string; quoted: boolean; kind: ValueKind; operators: readonly Operator[] };
type Row = { field: string; operator: Operator; value: string };

const EMPTY_OPERATORS: readonly Operator[] = ["is empty", "is not empty"];
const LIST_OPERATORS: readonly Operator[] = ["in", "not in"];

function builderFields(options: FilterOptions): BuilderField[] {
  return [
    ...STANDARD_FIELDS.map((name) => ({
      name,
      label: FIELD_DEFINITIONS[name].label,
      quoted: false,
      kind: FIELD_DEFINITIONS[name].kind,
      operators: FIELD_DEFINITIONS[name].operators,
    })),
    ...options.customFields.flatMap((field) => {
      const definition = customFieldDefinition(field.name, field.type);
      return definition.operators.length === 0
        ? []
        : [{ name: field.name, label: field.name, quoted: true, kind: definition.kind, operators: definition.operators }];
    }),
  ];
}

function suggestions(kind: ValueKind, options: FilterOptions): string[] {
  switch (kind) {
    case "project":
      return options.projects.map((project) => project.key);
    case "status":
      return options.statuses;
    case "type":
      return options.types;
    case "priority":
      return options.priorities;
    case "resolution":
      return options.resolutions;
    case "category":
      return [...CATEGORY_VALUES];
    case "person":
      return ["me"];
    case "sprint":
      return [...SPRINT_STATES];
    case "component":
      return options.components;
    case "version":
      return [...VERSION_STATE_VALUES, ...options.versions];
    case "boolean":
      return ["yes", "no"];
    case "date":
    case "instant":
      return ["today", "-7d", "+7d"];
    default:
      return [];
  }
}

function parsed(text: string): ParsedFilter | null {
  try {
    return parseFilter(text);
  } catch {
    return null;
  }
}

/** The builder's rows for a filter it can show, or null (D19). */
function rowsOf(filter: ParsedFilter | null): Row[] | null {
  if (!filter) return null;
  const conditions = builderConditions(filter.where);
  if (!conditions) return null;
  return conditions.map((condition) => ({
    field: condition.field.name,
    operator: condition.operator,
    value: condition.values.map((value) => value.text).join(", "),
  }));
}

function textOf(rows: Row[], fields: BuilderField[], orderBy: readonly SortTerm[]): string {
  const where = rows.flatMap((row) => {
    const field = fields.find((candidate) => candidate.name === row.field);
    if (!field) return [];
    const empty = EMPTY_OPERATORS.includes(row.operator);
    const list = LIST_OPERATORS.includes(row.operator);
    const values = empty
      ? []
      : (list ? row.value.split(",") : [row.value])
          .map((value) => value.trim())
          .filter(Boolean)
          .map((value) => ({ text: value, quoted: false }));
    if (!empty && values.length === 0) return [];
    return [formatCondition({ field: { name: field.name, quoted: field.quoted, start: 0, end: 0 }, operator: row.operator, values: values.map((value) => ({ ...value, start: 0, end: 0 })) })];
  });
  return [where.join(" and "), formatOrderBy(orderBy)].filter(Boolean).join(" ");
}

/**
 * The filter, as text or in the builder (8.1, D19): both edit the same text, which the form sends.
 * The builder shows filters joined by `and`; others are edited as text. A mistake is shown with its
 * line and column (D7).
 */
export function FilterEditor({
  action,
  text,
  problem,
  options,
  hidden,
}: {
  /** Where the form goes. */
  action: string;
  text: string;
  problem: FilterProblemView;
  options: FilterOptions;
  /** Kept as they are, such as the columns. */
  hidden: Record<string, string>;
}) {
  const fields = useMemo(() => builderFields(options), [options]);
  const [value, setValue] = useState(text);
  const [mode, setMode] = useState<"text" | "builder">("text");
  // The builder's rows while it is open, so a condition still being filled in isn't lost: the text
  // holds only complete conditions.
  const [draft, setDraft] = useState<Row[] | null>(null);
  const current = parsed(value);
  const rows = mode === "builder" ? (draft ?? rowsOf(current)) : rowsOf(current);
  const ids = useId();
  const problemId = `${ids}-problem`;

  const setRows = (next: Row[]) => {
    setDraft(next);
    setValue(textOf(next, fields, current?.orderBy ?? []));
  };
  const update = (index: number, change: Partial<Row>) => {
    if (!rows) return;
    setRows(rows.map((row, at) => (at === index ? { ...row, ...change } : row)));
  };

  return (
    <form action={action} method="get" role="search" aria-label="Filter items" className="mb-4">
      {Object.entries(hidden).map(([name, hiddenValue]) =>
        hiddenValue ? <input key={name} type="hidden" name={name} value={hiddenValue} /> : null,
      )}
      <div role="group" aria-label="Edit the filter as" className="mb-2 inline-flex rounded-md border border-line p-0.5 text-sm">
        {(["text", "builder"] as const).map((choice) => (
          <button
            key={choice}
            type="button"
            aria-pressed={mode === choice}
            onClick={() => {
              setMode(choice);
              setDraft(null);
            }}
            className={`min-h-8 rounded px-3 ${mode === choice ? "bg-accent-soft font-semibold text-accent" : "hover:bg-hover"}`}
          >
            {choice === "text" ? "Text" : "Builder"}
          </button>
        ))}
      </div>
      {mode === "text" || !rows ? (
        <>
          {mode === "builder" && (
            <p className="mb-2 text-sm text-muted">
              The builder shows conditions joined by &quot;and&quot;. Edit this filter as text.
            </p>
          )}
          <label className="block text-sm font-medium" htmlFor={`${ids}-text`}>
            Filter
          </label>
          <textarea
            id={`${ids}-text`}
            name="q"
            rows={2}
            maxLength={2000}
            spellCheck={false}
            autoComplete="off"
            value={value}
            onChange={(event) => setValue(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              }
            }}
            aria-invalid={problem ? true : undefined}
            aria-describedby={problem ? problemId : `${ids}-hint`}
            placeholder='project = WEB and status != Done order by priority desc'
            className={`mt-1 font-mono text-sm ${inputClass}`}
          />
          <p id={`${ids}-hint`} className="mt-1 text-xs text-muted">
            Fields such as project, status, assignee, label and due, joined with and, or and not. Words: text ~ &quot;login
            error&quot;.
          </p>
        </>
      ) : (
        <div>
          <input type="hidden" name="q" value={value} />
          <ul aria-label="Conditions" className="space-y-2">
            {rows.map((row, index) => {
              const field = fields.find((candidate) => candidate.name === row.field) ?? fields[0];
              const needsValue = !EMPTY_OPERATORS.includes(row.operator);
              const listId = `${ids}-values-${index}`;
              const values = suggestions(field.kind, options);
              return (
                <li key={index} className="flex flex-wrap items-end gap-2">
                  <label className="text-sm">
                    <span className="sr-only">Field of condition {index + 1}</span>
                    <select
                      value={field.name}
                      onChange={(event) => {
                        const next = fields.find((candidate) => candidate.name === event.target.value)!;
                        update(index, { field: next.name, operator: next.operators[0], value: "" });
                      }}
                      className={inputClass}
                    >
                      {fields.map((candidate) => (
                        <option key={`${candidate.quoted}:${candidate.name}`} value={candidate.name}>
                          {candidate.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="text-sm">
                    <span className="sr-only">Operator of condition {index + 1}</span>
                    <select
                      value={row.operator}
                      onChange={(event) => update(index, { operator: event.target.value as Operator })}
                      className={inputClass}
                    >
                      {field.operators.map((operator) => (
                        <option key={operator} value={operator}>
                          {operator}
                        </option>
                      ))}
                    </select>
                  </label>
                  {needsValue && (
                    <label className="min-w-40 flex-1 text-sm">
                      <span className="sr-only">Value of condition {index + 1}</span>
                      <input
                        value={row.value}
                        list={values.length > 0 ? listId : undefined}
                        onChange={(event) => update(index, { value: event.target.value })}
                        placeholder={LIST_OPERATORS.includes(row.operator) ? "Values, separated by commas" : "Value"}
                        className={inputClass}
                      />
                      {values.length > 0 && (
                        <datalist id={listId}>
                          {values.map((suggestion) => (
                            <option key={suggestion} value={suggestion} />
                          ))}
                        </datalist>
                      )}
                    </label>
                  )}
                  <button
                    type="button"
                    onClick={() => setRows(rows.filter((_, at) => at !== index))}
                    className={buttonClass("quiet")}
                  >
                    <Trash2 aria-hidden size={16} />
                    <span className="sr-only">Remove condition {index + 1}</span>
                  </button>
                </li>
              );
            })}
          </ul>
          <button
            type="button"
            onClick={() => setRows([...rows, { field: "project", operator: "=", value: "" }])}
            className={buttonClass("quiet", "mt-2")}
          >
            <Plus aria-hidden size={16} />
            Add condition
          </button>
        </div>
      )}
      {problem && (
        <p id={problemId} role="alert" className="mt-2 rounded-md border-l-4 border-danger bg-danger-soft px-3 py-2 text-sm">
          Line {problem.line}, column {problem.column}: {problem.message}
        </p>
      )}
      <button type="submit" className={buttonClass("primary", "mt-3")}>
        <Search aria-hidden size={16} />
        Search
      </button>
    </form>
  );
}
