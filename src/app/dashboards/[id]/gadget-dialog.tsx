"use client";

import { Plus, Settings2, X } from "lucide-react";
import { useActionState, useEffect, useId, useRef, useState } from "react";

import { buttonClass } from "@/components/button-kinds";
import { inputClass } from "@/components/fields";
import { SubmitButton } from "@/components/submit-button";
import {
  CREATED_DAYS,
  GADGET_HELP,
  GADGET_LABELS,
  GADGET_ROWS,
  GADGET_TYPES,
  MAX_ACTIVITY_PROJECTS,
  MAX_GADGET_COLUMNS,
  MAX_NOTE,
  type AnyGadget,
  type GadgetSource,
  type GadgetType,
} from "@/modules/dashboards/dashboard-rules";
import type { getGadgetOptions } from "@/modules/dashboards/gadgets";

import { addGadgetAction, updateGadgetAction } from "../actions";

export type GadgetOptions = Awaited<ReturnType<typeof getGadgetOptions>>;

type Draft = {
  type: GadgetType;
  source: string;
  columns: string[];
  rows: number;
  field: string;
  chart: "pie" | "bar";
  activityKind: "projects" | "filter";
  projectIds: string[];
  filterId: string;
  projectId: string;
  unit: "estimate" | "count";
  days: number;
  text: string;
};

const sourceValue = (source: GadgetSource) => (source.kind === "project" ? `project:${source.projectId}` : `filter:${source.filterId}`);

function draftOf(gadget: AnyGadget | null, options: GadgetOptions): Draft {
  const firstProject = options.projects[0]?.id ?? "";
  const draft: Draft = {
    type: gadget?.type ?? "filter-results",
    source: firstProject ? `project:${firstProject}` : options.filters[0] ? `filter:${options.filters[0].id}` : "",
    columns: ["key", "summary", "status"],
    rows: 10,
    field: "status",
    chart: "pie",
    activityKind: "projects",
    projectIds: firstProject ? [firstProject] : [],
    filterId: options.filters[0]?.id ?? "",
    projectId: options.projects.find((project) => project.template === "scrum")?.id ?? "",
    unit: "estimate",
    days: 30,
    text: "",
  };
  if (!gadget) return draft;
  switch (gadget.type) {
    case "filter-results":
      return { ...draft, source: sourceValue(gadget.settings.source), columns: gadget.settings.columns, rows: gadget.settings.rows };
    case "count-by-field":
      return { ...draft, source: sourceValue(gadget.settings.source), field: gadget.settings.field, chart: gadget.settings.chart };
    case "activity":
      return gadget.settings.source.kind === "projects"
        ? { ...draft, activityKind: "projects", projectIds: gadget.settings.source.projectIds }
        : { ...draft, activityKind: "filter", filterId: gadget.settings.source.filterId };
    case "sprint-burndown":
      return { ...draft, projectId: gadget.settings.projectId, unit: gadget.settings.unit };
    case "created-vs-resolved":
      return { ...draft, source: sourceValue(gadget.settings.source), days: gadget.settings.days };
    case "text-note":
      return { ...draft, text: gadget.settings.text };
    default:
      return draft;
  }
}

function sourceOf(value: string): GadgetSource | null {
  const [kind, id] = value.split(":");
  if (kind === "project" && id) return { kind: "project", projectId: id };
  if (kind === "filter" && id) return { kind: "filter", filterId: id };
  return null;
}

/** The settings the server checks again (D18): IDs, choices and the note text only. */
function settingsOf(draft: Draft): unknown {
  switch (draft.type) {
    case "filter-results":
      return { source: sourceOf(draft.source), columns: draft.columns, rows: draft.rows };
    case "count-by-field":
      return { source: sourceOf(draft.source), field: draft.field, chart: draft.chart };
    case "assigned-to-me":
      return {};
    case "activity":
      return {
        source:
          draft.activityKind === "projects"
            ? { kind: "projects", projectIds: draft.projectIds }
            : { kind: "filter", filterId: draft.filterId },
      };
    case "sprint-burndown":
      return { projectId: draft.projectId, unit: draft.unit };
    case "created-vs-resolved":
      return { source: sourceOf(draft.source), days: draft.days };
    case "text-note":
      return { text: draft.text };
  }
}

const controlClass = `mt-1 text-base font-normal ${inputClass}`;

/**
 * Adds a gadget or changes one's settings (D16, D18), in a dialog. Projects and filters offered are
 * those the owner can open now; each viewer's access is checked again when the gadget runs (D17).
 */
export function GadgetDialog({
  dashboardId,
  version,
  options,
  editing,
  trigger,
}: {
  dashboardId: string;
  version: number;
  options: GadgetOptions;
  editing?: { gadgetId: string; gadget: AnyGadget };
  /** What opens it: the Add gadget button, or a gadget's settings button named for it. */
  trigger: "add" | { gadgetTitle: string };
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState<Draft>(() => draftOf(editing?.gadget ?? null, options));
  const [state, run, pending] = useActionState(editing ? updateGadgetAction : addGadgetAction, { status: "idle" });
  const ids = useId();
  const set = (change: Partial<Draft>) => setDraft((current) => ({ ...current, ...change }));
  const title = editing ? `Settings of ${GADGET_LABELS[editing.gadget.type]}` : "Add a gadget";

  useEffect(() => {
    if (state.status === "done") dialog.current?.close();
  }, [state]);

  const open = () => {
    setDraft(draftOf(editing?.gadget ?? null, options));
    dialog.current?.showModal();
  };
  const scrum = options.projects.filter((project) => project.template === "scrum");

  const sourcePicker = (
    <label className="block text-sm font-medium">
      Items from
      <select className={controlClass} value={draft.source} onChange={(event) => set({ source: event.target.value })} required>
        {options.projects.length > 0 && (
          <optgroup label="Projects">
            {options.projects.map((project) => (
              <option key={project.id} value={`project:${project.id}`}>
                {project.name} ({project.key})
              </option>
            ))}
          </optgroup>
        )}
        {options.filters.length > 0 && (
          <optgroup label="Saved filters">
            {options.filters.map((filter) => (
              <option key={filter.id} value={`filter:${filter.id}`}>
                {filter.name}
              </option>
            ))}
          </optgroup>
        )}
      </select>
    </label>
  );

  return (
    <>
      {trigger === "add" ? (
        <button type="button" onClick={open} className={buttonClass("primary")}>
          <Plus aria-hidden size={16} />
          Add gadget
        </button>
      ) : (
        <button
          type="button"
          onClick={open}
          className="inline-flex min-h-8 min-w-8 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-fg"
          aria-label={`Settings of ${trigger.gadgetTitle}`}
        >
          <Settings2 aria-hidden size={16} />
        </button>
      )}
      <dialog
        ref={dialog}
        aria-labelledby={`${ids}-title`}
        onClick={(event) => {
          if (event.target === dialog.current) dialog.current?.close();
        }}
        className="mx-auto mt-[8vh] w-[34rem] max-w-[calc(100vw-2rem)] rounded-lg border border-line bg-raised p-0 text-fg shadow-xl backdrop:bg-black/40"
      >
        <div className="flex items-center justify-between border-b border-line px-4 py-3">
          <h2 id={`${ids}-title`} className="text-lg font-semibold">
            {title}
          </h2>
          <button
            type="button"
            onClick={() => dialog.current?.close()}
            className="inline-flex min-h-9 min-w-9 items-center justify-center rounded-md hover:bg-hover"
            aria-label="Close"
          >
            <X aria-hidden size={18} />
          </button>
        </div>
        <form action={run} autoComplete="off" className="flex flex-col gap-4 px-4 py-4">
          <input type="hidden" name="dashboardId" value={dashboardId} />
          <input type="hidden" name="version" value={version} />
          {editing ? (
            <input type="hidden" name="gadgetId" value={editing.gadgetId} />
          ) : (
            <input type="hidden" name="type" value={draft.type} />
          )}
          <input type="hidden" name="settings" value={JSON.stringify(settingsOf(draft))} />

          {!editing && (
            <fieldset>
              <legend className="mb-1 text-sm font-semibold">Gadget</legend>
              <div className="grid gap-1">
                {GADGET_TYPES.map((type) => (
                  <label key={type} className="flex items-start gap-2 rounded-md px-1 py-1 text-sm hover:bg-hover">
                    <input
                      type="radio"
                      name="gadgetType"
                      className="mt-1"
                      checked={draft.type === type}
                      onChange={() => set({ type })}
                    />
                    <span>
                      <span className="font-medium">{GADGET_LABELS[type]}</span>
                      <span className="block text-muted">{GADGET_HELP[type]}</span>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
          )}

          {draft.type === "filter-results" && (
            <>
              {sourcePicker}
              <fieldset>
                <legend className="text-sm font-medium">Columns (up to {MAX_GADGET_COLUMNS})</legend>
                <div className="mt-1 grid gap-1 sm:grid-cols-2">
                  {options.columns.map((column) => (
                    <label key={column.id} className="flex items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={draft.columns.includes(column.id)}
                        disabled={!draft.columns.includes(column.id) && draft.columns.length >= MAX_GADGET_COLUMNS}
                        onChange={(event) =>
                          set({
                            columns: event.target.checked
                              ? [...draft.columns, column.id]
                              : draft.columns.filter((id) => id !== column.id),
                          })
                        }
                      />
                      {column.label}
                    </label>
                  ))}
                </div>
              </fieldset>
              <label className="block text-sm font-medium">
                Rows
                <select className={controlClass} value={draft.rows} onChange={(event) => set({ rows: Number(event.target.value) })}>
                  {GADGET_ROWS.map((rows) => (
                    <option key={rows} value={rows}>
                      {rows}
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}

          {draft.type === "count-by-field" && (
            <>
              {sourcePicker}
              <label className="block text-sm font-medium">
                Count by
                <select className={controlClass} value={draft.field} onChange={(event) => set({ field: event.target.value })}>
                  {options.countFields.map((field) => (
                    <option key={field.id} value={field.id}>
                      {field.label}
                    </option>
                  ))}
                </select>
              </label>
              <fieldset className="flex flex-wrap gap-4 text-sm">
                <legend className="mb-1 font-medium">Show as</legend>
                <label className="flex items-center gap-1.5">
                  <input type="radio" name="chart" checked={draft.chart === "pie"} onChange={() => set({ chart: "pie" })} />
                  Pie, up to 6 slices
                </label>
                <label className="flex items-center gap-1.5">
                  <input type="radio" name="chart" checked={draft.chart === "bar"} onChange={() => set({ chart: "bar" })} />
                  Bars, up to 20
                </label>
              </fieldset>
            </>
          )}

          {draft.type === "assigned-to-me" && (
            <p className="text-sm text-muted">Shows whoever opens the dashboard their own unresolved items. Nothing to set.</p>
          )}

          {draft.type === "activity" && (
            <>
              <fieldset className="flex flex-wrap gap-4 text-sm">
                <legend className="mb-1 font-medium">Activity from</legend>
                <label className="flex items-center gap-1.5">
                  <input
                    type="radio"
                    name="activityKind"
                    checked={draft.activityKind === "projects"}
                    onChange={() => set({ activityKind: "projects" })}
                  />
                  Projects
                </label>
                <label className="flex items-center gap-1.5">
                  <input
                    type="radio"
                    name="activityKind"
                    checked={draft.activityKind === "filter"}
                    onChange={() => set({ activityKind: "filter" })}
                    disabled={options.filters.length === 0}
                  />
                  A saved filter
                </label>
              </fieldset>
              {draft.activityKind === "projects" ? (
                <fieldset>
                  <legend className="text-sm font-medium">Projects (up to {MAX_ACTIVITY_PROJECTS})</legend>
                  <div className="mt-1 grid max-h-48 gap-1 overflow-y-auto sm:grid-cols-2">
                    {options.projects.map((project) => (
                      <label key={project.id} className="flex items-center gap-2 text-sm">
                        <input
                          type="checkbox"
                          checked={draft.projectIds.includes(project.id)}
                          disabled={!draft.projectIds.includes(project.id) && draft.projectIds.length >= MAX_ACTIVITY_PROJECTS}
                          onChange={(event) =>
                            set({
                              projectIds: event.target.checked
                                ? [...draft.projectIds, project.id]
                                : draft.projectIds.filter((id) => id !== project.id),
                            })
                          }
                        />
                        {project.name} ({project.key})
                      </label>
                    ))}
                  </div>
                </fieldset>
              ) : (
                <label className="block text-sm font-medium">
                  Saved filter
                  <select className={controlClass} value={draft.filterId} onChange={(event) => set({ filterId: event.target.value })}>
                    {options.filters.map((filter) => (
                      <option key={filter.id} value={filter.id}>
                        {filter.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </>
          )}

          {draft.type === "sprint-burndown" &&
            (scrum.length === 0 ? (
              <p className="text-sm text-muted">You can browse no Scrum project, so there is no sprint to show.</p>
            ) : (
              <>
                <label className="block text-sm font-medium">
                  Scrum project
                  <select className={controlClass} value={draft.projectId} onChange={(event) => set({ projectId: event.target.value })}>
                    {scrum.map((project) => (
                      <option key={project.id} value={project.id}>
                        {project.name} ({project.key})
                      </option>
                    ))}
                  </select>
                </label>
                <fieldset className="flex flex-wrap gap-4 text-sm">
                  <legend className="mb-1 font-medium">Measure</legend>
                  <label className="flex items-center gap-1.5">
                    <input type="radio" name="unit" checked={draft.unit === "estimate"} onChange={() => set({ unit: "estimate" })} />
                    Estimates
                  </label>
                  <label className="flex items-center gap-1.5">
                    <input type="radio" name="unit" checked={draft.unit === "count"} onChange={() => set({ unit: "count" })} />
                    Item count
                  </label>
                </fieldset>
              </>
            ))}

          {draft.type === "created-vs-resolved" && (
            <>
              {sourcePicker}
              <label className="block text-sm font-medium">
                Days
                <select className={controlClass} value={draft.days} onChange={(event) => set({ days: Number(event.target.value) })}>
                  {CREATED_DAYS.map((days) => (
                    <option key={days} value={days}>
                      Last {days} days
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}

          {draft.type === "text-note" && (
            <label className="block text-sm font-medium">
              Text
              <textarea
                className={controlClass}
                rows={6}
                maxLength={MAX_NOTE}
                value={draft.text}
                onChange={(event) => set({ text: event.target.value })}
                required
              />
              <span className="mt-1 block font-normal text-muted">
                Plain text, up to {MAX_NOTE.toLocaleString("en")} characters. Addresses starting with https:// become links.
              </span>
            </label>
          )}

          <div aria-live="polite" className="text-sm">
            {state.status === "failed" && (
              <p role="alert" className="rounded-md border-l-4 border-danger bg-danger-soft px-3 py-2">
                {state.message}
              </p>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            <SubmitButton pending={pending} kind="primary">
              {editing ? "Save gadget" : "Add gadget"}
            </SubmitButton>
            <button type="button" className={buttonClass("secondary")} onClick={() => dialog.current?.close()}>
              Cancel
            </button>
          </div>
        </form>
      </dialog>
    </>
  );
}
