"use client";

import { useActionState, useId, useMemo, useState, type ReactNode } from "react";

import { startBulkEditAction } from "@/app/search/actions";
import { inputClass } from "@/components/fields";
import { SubmitButton } from "@/components/submit-button";
import type { FieldType } from "@/modules/fields/field-rules";
import type { BulkChange } from "@/modules/filters/saved-filter-rules";
import { newRequestKey } from "@/components/request-key";

type Named = { id: string; name: string };

export type BulkOptions = {
  count: number;
  projects: { key: string; name: string }[];
  people: { id: string; name: string; email: string | null }[];
  priorities: Named[];
  statuses: (Named & { category: "todo" | "in_progress" | "done" | string })[];
  resolutions: Named[];
  sprints: (Named & { state: string })[];
  /** Of the one project the items are in (Phase 15 D24). */
  components: Named[];
  versions: (Named & { state: string })[];
  fields: (Named & { type: FieldType; options: Named[] })[];
};

/** Components and versions, added or removed (Phase 15 D24). */
const LIST_CHANGES = [
  { key: "componentsAdd", field: "components-add", label: "components: add", of: "components" },
  { key: "componentsRemove", field: "components-remove", label: "components: remove", of: "components" },
  { key: "fixVersionsAdd", field: "fixVersions-add", label: "fix versions: add", of: "versions" },
  { key: "fixVersionsRemove", field: "fixVersions-remove", label: "fix versions: remove", of: "versions" },
  { key: "affectsVersionsAdd", field: "affectsVersions-add", label: "affects versions: add", of: "versions" },
  { key: "affectsVersionsRemove", field: "affectsVersions-remove", label: "affects versions: remove", of: "versions" },
] as const;

const splitLabels = (value: string) =>
  [...new Set(value.split(",").map((label) => label.trim()).filter(Boolean))].slice(0, 20);

/**
 * Chooses a bulk edit's changes (8.6, D26): each field to change is ticked, then given its value.
 * Status and sprint are offered only when every item is in one project. The changes go to the
 * server as one list, and the edit runs in the background.
 */
export function BulkEditForm({
  options,
  selection,
}: {
  options: BulkOptions;
  /** What was chosen: item IDs, or a filter's text or saved filter for every result. */
  selection: { itemIds: string[]; text: string; filterId: string | null };
}) {
  const [state, run, pending] = useActionState(startBulkEditAction, { status: "idle" });
  const [requestKey] = useState(() => newRequestKey());
  const [on, setOn] = useState<Record<string, boolean>>({});
  const [values, setValues] = useState<Record<string, unknown>>({});
  const ids = useId();
  const toggle = (key: string) => setOn((current) => ({ ...current, [key]: !current[key] }));
  const set = (key: string, value: unknown) => setValues((current) => ({ ...current, [key]: value }));
  const value = (key: string, fallback: unknown = "") => values[key] ?? fallback;

  const changes = useMemo(() => {
    const list: BulkChange[] = [];
    if (on.assignee) list.push({ field: "assignee", value: (value("assignee") as string) || null });
    if (on.priority && value("priority")) list.push({ field: "priority", value: value("priority") as string });
    if (on.labelsAdd && splitLabels(value("labelsAdd") as string).length) {
      list.push({ field: "labels-add", value: splitLabels(value("labelsAdd") as string) });
    }
    if (on.labelsRemove && splitLabels(value("labelsRemove") as string).length) {
      list.push({ field: "labels-remove", value: splitLabels(value("labelsRemove") as string) });
    }
    if (on.dueDate) list.push({ field: "dueDate", value: (value("dueDate") as string) || null });
    if (on.startDate) list.push({ field: "startDate", value: (value("startDate") as string) || null });
    if (on.sprint) list.push({ field: "sprint", value: (value("sprint") as string) || null });
    for (const change of LIST_CHANGES) {
      const chosen = (values[change.key] as string[] | undefined) ?? [];
      if (on[change.key] && chosen.length > 0) list.push({ field: change.field, value: chosen });
    }
    for (const field of options.fields) {
      const key = `field:${field.id}`;
      if (!on[key]) continue;
      const raw = values[key];
      const fieldValue =
        field.type === "checkbox"
          ? raw
            ? true
            : null
          : Array.isArray(raw)
            ? raw.length
              ? raw
              : null
            : typeof raw === "string" && raw !== ""
              ? raw
              : null;
      list.push({ field: "custom", fieldId: field.id, value: fieldValue as string | string[] | true | null });
    }
    if (on.transition && value("status")) {
      list.push({ field: "transition", toStatusId: value("status") as string, resolutionId: (value("resolution") as string) || null });
    }
    return list;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `value` reads `values`
  }, [on, values, options.fields]);

  const target = options.statuses.find((status) => status.id === value("status"));
  const row = (key: string, label: string, control: ReactNode) => (
    <div key={key} className="grid gap-2 border-b border-line py-3 sm:grid-cols-[14rem_1fr] sm:items-center">
      <label className="flex min-h-6 items-center gap-2 text-sm font-medium">
        <input type="checkbox" checked={Boolean(on[key])} onChange={() => toggle(key)} aria-controls={`${ids}-${key}`} />
        Change {label}
      </label>
      <div id={`${ids}-${key}`} hidden={!on[key]}>
        {control}
      </div>
    </div>
  );
  const select = (key: string, label: string, choices: Named[], empty?: string) => (
    <select aria-label={label} value={value(key) as string} onChange={(event) => set(key, event.target.value)} className={inputClass}>
      {empty !== undefined ? <option value="">{empty}</option> : <option value="">Choose…</option>}
      {choices.map((choice) => (
        <option key={choice.id} value={choice.id}>
          {choice.name}
        </option>
      ))}
    </select>
  );

  return (
    <form action={run} autoComplete="off">
      <input type="hidden" name="changes" value={JSON.stringify(changes)} />
      <input type="hidden" name="requestKey" value={requestKey} />
      <input type="hidden" name="text" value={selection.text} />
      <input type="hidden" name="filterId" value={selection.filterId ?? ""} />
      {selection.itemIds.map((itemId) => (
        <input key={itemId} type="hidden" name="itemIds" value={itemId} />
      ))}
      <fieldset>
        <legend className="mb-1 text-lg font-semibold">Changes</legend>
        {row("assignee", "assignee", select("assignee", "Assignee", options.people.map((p) => ({ id: p.id, name: p.email ? `${p.name} (${p.email})` : p.name })), "Unassigned"))}
        {row("priority", "priority", select("priority", "Priority", options.priorities))}
        {row(
          "labelsAdd",
          "labels: add",
          <input aria-label="Labels to add" placeholder="Labels, separated by commas" value={value("labelsAdd") as string} onChange={(event) => set("labelsAdd", event.target.value)} className={inputClass} />,
        )}
        {row(
          "labelsRemove",
          "labels: remove",
          <input aria-label="Labels to remove" placeholder="Labels, separated by commas" value={value("labelsRemove") as string} onChange={(event) => set("labelsRemove", event.target.value)} className={inputClass} />,
        )}
        {row("dueDate", "due date", <input type="date" aria-label="Due date, empty to clear" value={value("dueDate") as string} onChange={(event) => set("dueDate", event.target.value)} className={inputClass} />)}
        {row("startDate", "start date", <input type="date" aria-label="Start date, empty to clear" value={value("startDate") as string} onChange={(event) => set("startDate", event.target.value)} className={inputClass} />)}
        {options.sprints.length > 0 &&
          row("sprint", "sprint", select("sprint", "Sprint", options.sprints.map((s) => ({ id: s.id, name: `${s.name} (${s.state})` })), "No sprint (backlog)"))}
        {LIST_CHANGES.map((change) => {
          const choices: Named[] =
            change.of === "components"
              ? options.components
              : options.versions.map((v) => ({ id: v.id, name: v.state === "released" ? `${v.name} (released)` : v.name }));
          if (choices.length === 0) return null;
          const chosen = (values[change.key] as string[] | undefined) ?? [];
          return row(
            change.key,
            change.label,
            <fieldset aria-label={`${change.label[0].toUpperCase()}${change.label.slice(1)}`} className="grid gap-1 sm:grid-cols-2">
              {choices.map((choice) => (
                <label key={choice.id} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={chosen.includes(choice.id)}
                    onChange={() =>
                      set(change.key, chosen.includes(choice.id) ? chosen.filter((id) => id !== choice.id) : [...chosen, choice.id])
                    }
                  />
                  {choice.name}
                </label>
              ))}
            </fieldset>,
          );
        })}
        {options.fields.map((field) => {
          const key = `field:${field.id}`;
          let control: ReactNode;
          switch (field.type) {
            case "single-choice":
              control = select(key, field.name, field.options, "None");
              break;
            case "person":
              control = select(key, field.name, options.people, "None");
              break;
            case "multiple-choice":
            case "people": {
              const choices = field.type === "people" ? options.people : field.options;
              const chosen = (values[key] as string[] | undefined) ?? [];
              control = (
                <fieldset aria-label={field.name} className="grid gap-1 sm:grid-cols-2">
                  {choices.map((choice) => (
                    <label key={choice.id} className="flex items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={chosen.includes(choice.id)}
                        onChange={() => set(key, chosen.includes(choice.id) ? chosen.filter((id) => id !== choice.id) : [...chosen, choice.id])}
                      />
                      {choice.name}
                    </label>
                  ))}
                </fieldset>
              );
              break;
            }
            case "checkbox":
              control = (
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={Boolean(values[key])} onChange={() => set(key, !values[key])} />
                  {field.name}: ticked
                </label>
              );
              break;
            default:
              control = (
                <input
                  aria-label={`${field.name}, empty to clear`}
                  type={field.type === "date" ? "date" : field.type === "number" ? "text" : field.type === "date-time" ? "datetime-local" : "text"}
                  inputMode={field.type === "number" ? "decimal" : undefined}
                  value={(values[key] as string) ?? ""}
                  onChange={(event) => set(key, event.target.value)}
                  className={inputClass}
                />
              );
          }
          return row(key, field.name, control);
        })}
        {options.statuses.length > 0 &&
          row(
            "transition",
            "status",
            <div className="flex flex-wrap gap-2">
              {select("status", "Status", options.statuses)}
              {target?.category === "done" && select("resolution", "Resolution", options.resolutions, "Default resolution")}
            </div>,
          )}
      </fieldset>
      {options.projects.length > 1 && (
        <p className="mt-3 text-sm text-muted">
          The items are in {options.projects.length} projects, so status, sprint, components and versions can&apos;t be
          changed together.
        </p>
      )}
      <p className="mt-4 text-sm">
        {changes.length === 0
          ? "Tick the fields to change."
          : `${changes.length} ${changes.length === 1 ? "change" : "changes"} to ${options.count} ${options.count === 1 ? "item" : "items"}. Items you can't change are skipped and listed.`}
      </p>
      <SubmitButton pending={pending} kind="primary" disabled={changes.length === 0 || changes.length > 10}>
        Start bulk edit
      </SubmitButton>
      <div aria-live="polite" className="mt-2 text-sm">
        {state.status === "failed" && (
          <p role="alert" className="rounded-md border-l-4 border-danger bg-danger-soft px-3 py-2">
            {state.message}
          </p>
        )}
      </div>
    </form>
  );
}
