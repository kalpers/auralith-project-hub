"use client";

import type { JSONContent } from "@tiptap/core";
import { Pencil } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState, type ReactNode } from "react";

import { saveItemFieldAction, setItemEpicAction, suggestLabelsAction } from "@/app/items/actions";
import { planItemsAction } from "@/app/projects/sprint-actions";
import type { EstimateUnit } from "@/modules/permissions/project-permissions";
import type { RichText as Document } from "@/modules/work-items/content";
import {
  formatEstimate,
  MAX_SUMMARY,
  sameFieldValue,
  splitLabels,
  type EditableField,
  type ItemIcon,
} from "@/modules/work-items/item-rules";

import { Avatar } from "./avatar";
import { isEmptyDoc, RichTextEditor, type ImageUploads } from "./editor/rich-text-editor";
import { Badge, buttonClass, inputClass } from "./fields";
import { PriorityLabel, TypeIcon } from "./item-icons";
import { PersonPicker } from "./person-picker";
import { RichText } from "./rich-text";
import { newRequestKey } from "@/components/request-key";

export type Message = { kind: "error" | "conflict"; text: string } | null;

/** After a save that left out images of items the person can't see (Phase 11 D17). */
export function leftOutMessage(count: number | undefined): Message {
  if (!count) return null;
  return {
    kind: "conflict",
    text:
      count === 1
        ? "Saved without 1 image, which belongs to an item you can't see or can't attach files to."
        : `Saved without ${count} images, which belong to items you can't see or can't attach files to.`,
  };
}

export const CONFLICT =
  "Someone else changed this field, so your change wasn't saved. Their value is shown now.";
export const CONFLICT_EDITING =
  "Someone else changed this field, so your change wasn't saved. Save again to replace their change, or cancel to keep it.";

/** Saves one field with the value this screen last showed (2.9, D15). */
function useFieldSave(itemId: string, field: EditableField) {
  const router = useRouter();
  const [message, setMessage] = useState<Message>(null);
  const [pending, setPending] = useState(false);
  const save = async (
    shown: unknown,
    value: unknown,
    editing = false,
  ): Promise<{ saved: boolean; current?: unknown }> => {
    setPending(true);
    try {
      const result = await saveItemFieldAction({ itemId, field, shown, value });
      if (!result.ok) {
        setMessage({ kind: "error", text: result.message });
        return { saved: false };
      }
      router.refresh();
      if (result.value.outcome === "conflict") {
        setMessage({ kind: "conflict", text: editing ? CONFLICT_EDITING : CONFLICT });
        return { saved: false, current: result.value.current };
      }
      setMessage(leftOutMessage(result.value.imagesLeftOut));
      return { saved: true };
    } finally {
      setPending(false);
    }
  };
  return { save, message, setMessage, pending };
}

/**
 * An edit in progress keeps its words when the item changes elsewhere, and says so (D19). The value
 * shown when editing began is what the save is checked against.
 */
function useEditing<T>(field: EditableField, value: T) {
  const [baseline, setBaseline] = useState<T | null>(null);
  const editing = baseline !== null;
  const changedElsewhere = editing && !sameFieldValue(field, baseline, value);
  return { baseline, setBaseline, editing, changedElsewhere };
}

export function FieldMessage({ message }: { message: Message }) {
  return (
    <div aria-live="polite">
      {message && (
        <p
          role="alert"
          className={`mt-2 rounded-md border-l-4 px-3 py-2 text-sm ${
            message.kind === "conflict" ? "border-warning bg-warning-soft" : "border-danger bg-danger-soft"
          }`}
        >
          {message.text}
        </p>
      )}
    </div>
  );
}

export function ChangedElsewhere({ show }: { show: boolean }) {
  return show ? (
    <p className="mt-1">
      <Badge kind="warning">Changed by someone else</Badge>
    </p>
  ) : null;
}

export function EditButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="inline-flex size-8 shrink-0 items-center justify-center rounded text-muted hover:bg-hover hover:text-fg"
    >
      <Pencil aria-hidden size={16} />
    </button>
  );
}

export function SaveCancel({
  pending,
  onSave,
  onCancel,
  saveLabel = "Save",
}: {
  pending: boolean;
  onSave: () => void;
  onCancel: () => void;
  saveLabel?: string;
}) {
  return (
    <div className="mt-2 flex gap-2">
      <button type="button" disabled={pending} onClick={onSave} className={buttonClass("primary")}>
        {saveLabel}
      </button>
      <button type="button" disabled={pending} onClick={onCancel} className={buttonClass("secondary")}>
        Cancel
      </button>
    </div>
  );
}

/** The item's summary as the screen's heading, edited in place. */
export function SummaryField({
  itemId,
  value,
  mayEdit,
}: {
  itemId: string;
  value: string;
  mayEdit: boolean;
}) {
  const { save, message, setMessage, pending } = useFieldSave(itemId, "summary");
  const { baseline, setBaseline, editing, changedElsewhere } = useEditing("summary", value);
  const [draft, setDraft] = useState(value);
  const inputId = useId();

  const submit = async () => {
    const result = await save(baseline, draft, true);
    if (result.saved) setBaseline(null);
    else if (result.current !== undefined) setBaseline(result.current as string);
  };

  if (!editing) {
    return (
      <div>
        <div className="flex items-start gap-2">
          <h1 className="min-w-0 text-2xl leading-tight font-bold tracking-tight break-words sm:text-[1.75rem]">
            {value}
          </h1>
          {mayEdit && (
            <EditButton
              label="Edit summary"
              onClick={() => {
                setDraft(value);
                setMessage(null);
                setBaseline(value);
              }}
            />
          )}
        </div>
        <FieldMessage message={message} />
      </div>
    );
  }
  return (
    <div>
      <h1 className="sr-only">{value}</h1>
      <label htmlFor={inputId} className="text-sm font-medium">
        Summary
      </label>
      <input
        id={inputId}
        autoFocus
        autoComplete="off"
        maxLength={MAX_SUMMARY}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            void submit();
          }
          if (event.key === "Escape") setBaseline(null);
        }}
        className={`mt-1 text-xl font-semibold ${inputClass}`}
      />
      <ChangedElsewhere show={changedElsewhere} />
      <SaveCancel pending={pending} onSave={() => void submit()} onCancel={() => setBaseline(null)} />
      <FieldMessage message={message} />
    </div>
  );
}

/** The description, shown as rich text and edited with Save and Cancel (D14). */
export function DescriptionField({
  itemId,
  projectId,
  value,
  names,
  mayEdit,
  uploads,
}: {
  itemId: string;
  projectId: string;
  value: Document | null;
  names: Record<string, string>;
  mayEdit: boolean;
  /** With "attach files": images can be pasted, dropped or chosen (Phase 11 D16). */
  uploads?: ImageUploads;
}) {
  const { save, message, setMessage, pending } = useFieldSave(itemId, "description");
  const [baseline, setBaseline] = useState<{ doc: Document | null } | null>(null);
  const [draft, setDraft] = useState<JSONContent | null>(null);
  const editing = baseline !== null;
  const changedElsewhere = editing && !sameFieldValue("description", baseline.doc, value);

  const submit = async () => {
    const doc = draft === null ? baseline!.doc : isEmptyDoc(draft) ? null : draft;
    const result = await save(baseline!.doc, doc, true);
    if (result.saved) setBaseline(null);
    else if (result.current !== undefined) setBaseline({ doc: result.current as Document | null });
  };

  return (
    <section aria-labelledby={`${itemId}-description`} className="mt-6">
      <div className="mb-2 flex items-center gap-2">
        <h2 id={`${itemId}-description`} className="text-lg font-semibold">
          Description
        </h2>
        {mayEdit && !editing && (
          <EditButton
            label="Edit description"
            onClick={() => {
              setDraft(null);
              setMessage(null);
              setBaseline({ doc: value });
            }}
          />
        )}
      </div>
      {editing ? (
        <>
          <RichTextEditor
            initial={baseline.doc}
            names={names}
            projectId={projectId}
            label="Description"
            onChange={setDraft}
            uploads={uploads}
          />
          <ChangedElsewhere show={changedElsewhere} />
          <SaveCancel pending={pending} onSave={() => void submit()} onCancel={() => setBaseline(null)} />
        </>
      ) : value ? (
        <RichText doc={value} names={names} label="Item description" />
      ) : (
        <p className="text-sm text-muted">No description.</p>
      )}
      <FieldMessage message={message} />
    </section>
  );
}

/** A row of the details panel. */
function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[7rem_1fr] items-start gap-x-3 py-2">
      <dt className="pt-1.5 text-sm font-medium text-muted">{label}</dt>
      <dd className="min-w-0 text-sm">{children}</dd>
    </div>
  );
}

type Choice = { id: string; name: string };
type Person = Choice & { photo: string | null };

/** Type or priority: saved when chosen (D9). */
export function ChoiceField({
  itemId,
  field,
  label,
  value,
  choices,
  mayEdit,
  show,
}: {
  itemId: string;
  field: "type" | "priority";
  label: string;
  value: Choice;
  choices: Choice[];
  mayEdit: boolean;
  show: ReactNode;
}) {
  const { save, message, pending } = useFieldSave(itemId, field);
  const selectId = useId();
  // The screen keys this field by its value, so a change elsewhere starts it afresh.
  const [chosen, setChosen] = useState(value.id);
  const options = choices.some((choice) => choice.id === value.id) ? choices : [value, ...choices];

  return (
    <Detail label={label}>
      {mayEdit && options.length > 1 ? (
        <>
          <label htmlFor={selectId} className="sr-only">
            {label}
          </label>
          <select
            id={selectId}
            disabled={pending}
            value={chosen}
            onChange={async (event) => {
              const next = event.target.value;
              setChosen(next);
              const result = await save(value.id, next);
              if (!result.saved) setChosen(value.id);
            }}
            className={`py-1 text-sm ${inputClass}`}
          >
            {options.map((choice) => (
              <option key={choice.id} value={choice.id}>
                {choice.name}
              </option>
            ))}
          </select>
        </>
      ) : (
        <div className="pt-1.5">{show}</div>
      )}
      <FieldMessage message={message} />
    </Detail>
  );
}

export function TypeShown({ icon, name }: { icon: ItemIcon; name: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <TypeIcon icon={icon} name={name} decorative />
      {name}
    </span>
  );
}

export function PriorityShown({ rank, name }: { rank: number; name: string }) {
  return <PriorityLabel rank={rank} name={name} />;
}

/** A person's photo or initials and their name, linked to their profile (Phase 17 D15). */
export function PersonLink({ person }: { person: Person }) {
  return (
    <span className="inline-flex items-center gap-2">
      <Avatar name={person.name} size={22} photo={person.photo} />
      <Link href={`/people/${person.id}`} className="text-link inline-flex min-h-8 items-center">
        {person.name}
      </Link>
    </span>
  );
}

/** The assignee: anyone who can be assigned and see the item (D6). */
export function AssigneeField({
  itemId,
  projectId,
  value,
  mayAssign,
}: {
  itemId: string;
  projectId: string;
  value: Person | null;
  mayAssign: boolean;
}) {
  const { save, message, setMessage, pending } = useFieldSave(itemId, "assignee");
  const [choosing, setChoosing] = useState(false);
  const current = value?.id ?? null;

  return (
    <Detail label="Assignee">
      <div className="flex flex-wrap items-center gap-2 pt-1.5">
        {value ? <PersonLink person={value} /> : <span className="text-muted">Unassigned</span>}
        {mayAssign && !choosing && (
          <>
            <button
              type="button"
              className="text-sm text-link underline"
              onClick={() => {
                setMessage(null);
                setChoosing(true);
              }}
            >
              Change assignee
            </button>
            {value && (
              <button
                type="button"
                disabled={pending}
                className="text-sm text-link underline"
                onClick={() => void save(current, null)}
              >
                Unassign
              </button>
            )}
          </>
        )}
      </div>
      {choosing && (
        <div className="mt-2">
          <PersonPicker
            kind="assignee"
            projectId={projectId}
            itemId={itemId}
            label="Assign to"
            exclude={current ? [current] : []}
            autoFocus
            onPick={async (person) => {
              const result = await save(current, person.id);
              if (result.saved) setChoosing(false);
            }}
          />
          <button
            type="button"
            className={`mt-1 ${buttonClass("secondary")}`}
            onClick={() => setChoosing(false)}
          >
            Cancel
          </button>
        </div>
      )}
      <FieldMessage message={message} />
    </Detail>
  );
}

/** Labels, typed in one box; suggestions only from items the reader can view (D5). */
export function LabelsField({
  itemId,
  projectId,
  value,
  mayEdit,
}: {
  itemId: string;
  projectId: string;
  value: string[];
  mayEdit: boolean;
}) {
  const { save, message, setMessage, pending } = useFieldSave(itemId, "labels");
  const { baseline, setBaseline, editing, changedElsewhere } = useEditing("labels", value);
  const [draft, setDraft] = useState("");
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const listId = useId();
  const inputId = useId();

  useEffect(() => {
    if (!editing) return;
    const last = draft.split(/[\s,]+/).at(-1) ?? "";
    if (last.length < 1) return;
    const timer = setTimeout(async () => {
      const result = await suggestLabelsAction({ projectId, prefix: last });
      setSuggestions(result.ok ? result.value : []);
    }, 250);
    return () => clearTimeout(timer);
  }, [draft, editing, projectId]);

  const submit = async () => {
    const result = await save(baseline, splitLabels(draft), true);
    if (result.saved) setBaseline(null);
    else if (result.current !== undefined) setBaseline(result.current as string[]);
  };
  const head = draft.replace(/[^\s,]*$/, "");

  return (
    <Detail label="Labels">
      {editing ? (
        <>
          <label htmlFor={inputId} className="sr-only">
            Labels
          </label>
          <input
            id={inputId}
            autoFocus
            autoComplete="off"
            list={listId}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            className={`py-1 text-sm ${inputClass}`}
          />
          <datalist id={listId}>
            {suggestions.map((label) => (
              <option key={label} value={`${head}${label}`} />
            ))}
          </datalist>
          <p className="mt-1 text-xs text-muted">Separate labels with spaces or commas.</p>
          <ChangedElsewhere show={changedElsewhere} />
          <SaveCancel pending={pending} onSave={() => void submit()} onCancel={() => setBaseline(null)} />
        </>
      ) : (
        <div className="flex flex-wrap items-center gap-1 pt-1">
          {value.length === 0 && <span className="text-muted">None</span>}
          {value.map((label) => (
            <Badge key={label}>{label}</Badge>
          ))}
          {mayEdit && (
            <EditButton
              label="Edit labels"
              onClick={() => {
                setDraft(value.join(" "));
                setMessage(null);
                setBaseline(value);
              }}
            />
          )}
        </div>
      )}
      <FieldMessage message={message} />
    </Detail>
  );
}

type ReleaseChoice = { id: string; name: string; state?: string };

/** How a version reads beside its name: released or archived (Phase 15 D12). */
function versionNote(state: string | undefined): string {
  return state === "archived" ? " (archived)" : state === "released" ? " (released)" : "";
}

/**
 * Components, fix versions or affects versions (Phase 15 D4, D10 to D13, D19), chosen with check
 * boxes. Archived versions already on the item stay until unticked, but aren't offered. A subtask
 * shows its parent's versions, read only (D11).
 */
export function ReleaseListField({
  itemId,
  field,
  label,
  value,
  choices,
  mayEdit,
  inherited = false,
}: {
  itemId: string;
  field: "components" | "fixVersions" | "affectsVersions";
  label: string;
  value: ReleaseChoice[];
  choices: ReleaseChoice[];
  mayEdit: boolean;
  inherited?: boolean;
}) {
  const ids = value.map((entry) => entry.id).sort();
  const { save, message, setMessage, pending } = useFieldSave(itemId, field);
  const { baseline, setBaseline, editing, changedElsewhere } = useEditing(field, ids);
  const [chosen, setChosen] = useState<string[]>([]);
  const offered = [...choices, ...value.filter((entry) => !choices.some((choice) => choice.id === entry.id))];

  const submit = async () => {
    const result = await save(baseline, [...chosen].sort(), true);
    if (result.saved) setBaseline(null);
    else if (result.current !== undefined) setBaseline(result.current as string[]);
  };

  return (
    <Detail label={label}>
      {editing ? (
        <>
          <fieldset>
            <legend className="sr-only">{label}</legend>
            {offered.length === 0 && (
              <p className="pt-1.5 text-muted">
                {field === "components" ? "This project has no components yet." : "This project has no versions to choose."}
              </p>
            )}
            <div className="max-h-56 overflow-y-auto">
              {offered.map((choice) => (
                <label key={choice.id} className="flex min-h-8 items-center gap-2">
                  <input
                    type="checkbox"
                    checked={chosen.includes(choice.id)}
                    onChange={(event) =>
                      setChosen((list) =>
                        event.target.checked ? [...list, choice.id] : list.filter((id) => id !== choice.id),
                      )
                    }
                  />
                  {choice.name}
                  {versionNote(choice.state)}
                </label>
              ))}
            </div>
          </fieldset>
          <ChangedElsewhere show={changedElsewhere} />
          <SaveCancel pending={pending} onSave={() => void submit()} onCancel={() => setBaseline(null)} />
        </>
      ) : (
        <div className="flex flex-wrap items-center gap-1 pt-1">
          {value.length === 0 && <span className="text-muted">None</span>}
          {value.map((entry) => (
            <Badge key={entry.id}>
              {entry.name}
              {versionNote(entry.state)}
            </Badge>
          ))}
          {inherited && value.length > 0 && <span className="text-xs text-muted">From its parent</span>}
          {mayEdit && !inherited && (
            <EditButton
              label={`Edit ${label.toLowerCase()}`}
              onClick={() => {
                setChosen(ids);
                setMessage(null);
                setBaseline(ids);
              }}
            />
          )}
        </div>
      )}
      <FieldMessage message={message} />
    </Detail>
  );
}

/** A calendar day, without time (D6): the due date, or the start date (Phase 9 C1). */
export function DueDateField({
  itemId,
  value,
  shown,
  mayEdit,
  field = "dueDate",
}: {
  itemId: string;
  value: string | null;
  shown: ReactNode;
  mayEdit: boolean;
  field?: "dueDate" | "startDate";
}) {
  const { save, message, setMessage, pending } = useFieldSave(itemId, field);
  const { baseline, setBaseline, editing, changedElsewhere } = useEditing<{ day: string | null }>(
    field,
    { day: value },
  );
  const label = field === "dueDate" ? "Due date" : "Start date";
  const [draft, setDraft] = useState(value ?? "");
  const inputId = useId();

  const submit = async (day: string | null) => {
    const result = await save(baseline!.day, day, true);
    if (result.saved) setBaseline(null);
    else if (result.current !== undefined) setBaseline({ day: result.current as string | null });
  };

  return (
    <Detail label={label}>
      {editing ? (
        <>
          <label htmlFor={inputId} className="sr-only">
            {label}
          </label>
          <input
            id={inputId}
            type="date"
            autoFocus
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            className={`py-1 text-sm ${inputClass}`}
          />
          <ChangedElsewhere show={changedElsewhere} />
          <div className="flex flex-wrap gap-2">
            <SaveCancel
              pending={pending}
              onSave={() => void submit(draft || null)}
              onCancel={() => setBaseline(null)}
            />
            {baseline?.day && (
              <button
                type="button"
                disabled={pending}
                className={`mt-2 ${buttonClass("quiet")}`}
                onClick={() => void submit(null)}
              >
                Clear date
              </button>
            )}
          </div>
        </>
      ) : (
        <div className="flex items-center gap-1">
          <span className="pt-0.5">{value ? shown : <span className="text-muted">None</span>}</span>
          {mayEdit && (
            <EditButton
              label={`Edit ${label.toLowerCase()}`}
              onClick={() => {
                setDraft(value ?? "");
                setMessage(null);
                setBaseline({ day: value });
              }}
            />
          )}
        </div>
      )}
      <FieldMessage message={message} />
    </Detail>
  );
}

export { Detail };

/** The estimate, in the project's unit (5.5, Phase 8 D14). */
export function EstimateField({
  itemId,
  value,
  unit,
  mayEdit,
}: {
  itemId: string;
  value: number | null;
  unit: EstimateUnit;
  mayEdit: boolean;
}) {
  const { save, message, setMessage, pending } = useFieldSave(itemId, "estimate");
  const { baseline, setBaseline, editing, changedElsewhere } = useEditing<{ value: number | null }>(
    "estimate",
    { value },
  );
  const [draft, setDraft] = useState(value === null ? "" : String(value));
  const inputId = useId();
  const label = unit === "hours" ? "Estimate in hours" : "Estimate in story points";

  const submit = async (next: string | null) => {
    const result = await save(baseline!.value, next, true);
    if (result.saved) setBaseline(null);
    else if (result.current !== undefined) setBaseline({ value: result.current as number | null });
  };

  return (
    <Detail label="Estimate">
      {editing ? (
        <>
          <label htmlFor={inputId} className="sr-only">
            {label}
          </label>
          <input
            id={inputId}
            inputMode="decimal"
            autoFocus
            autoComplete="off"
            maxLength={7}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                void submit(draft.trim() || null);
              }
              if (event.key === "Escape") setBaseline(null);
            }}
            className={`w-28 py-1 text-sm ${inputClass}`}
          />
          <p className="mt-1 text-xs text-muted">
            {unit === "hours" ? "Hours" : "Story points"}, 0 to 9999, up to two decimals.
          </p>
          <ChangedElsewhere show={changedElsewhere} />
          <div className="flex flex-wrap gap-2">
            <SaveCancel
              pending={pending}
              onSave={() => void submit(draft.trim() || null)}
              onCancel={() => setBaseline(null)}
            />
            {baseline?.value !== null && baseline?.value !== undefined && (
              <button
                type="button"
                disabled={pending}
                className={`mt-2 ${buttonClass("quiet")}`}
                onClick={() => void submit(null)}
              >
                Clear estimate
              </button>
            )}
          </div>
        </>
      ) : (
        <div className="flex items-center gap-1">
          <span className="pt-0.5">
            {value === null ? <span className="text-muted">None</span> : formatEstimate(value, unit)}
          </span>
          {mayEdit && (
            <EditButton
              label="Edit estimate"
              onClick={() => {
                setDraft(value === null ? "" : String(value));
                setMessage(null);
                setBaseline({ value });
              }}
            />
          )}
        </div>
      )}
      <FieldMessage message={message} />
    </Detail>
  );
}

type EpicChoice = { id: string; key: string; summary: string };

/**
 * A standard item's epic (6.1, Phase 9 D3): chosen among the project's epics the person can view,
 * by people who can edit the item. A subtask shows its parent's, read only. A hidden epic shows as
 * none.
 */
export function EpicField({
  itemId,
  value,
  choices,
  mayChoose,
  inherited,
}: {
  itemId: string;
  value: EpicChoice | null;
  choices: EpicChoice[];
  mayChoose: boolean;
  inherited: boolean;
}) {
  const router = useRouter();
  const [message, setMessage] = useState<Message>(null);
  const [pending, setPending] = useState(false);
  const selectId = useId();
  // The screen keys this field by its value, so a change elsewhere starts it afresh.
  const [chosen, setChosen] = useState(value?.id ?? "");
  const options = value && !choices.some((choice) => choice.id === value.id) ? [value, ...choices] : choices;

  const choose = async (epicId: string) => {
    setChosen(epicId);
    setPending(true);
    try {
      const result = await setItemEpicAction({ itemId, shownEpicId: value?.id ?? null, epicId: epicId || null });
      if (!result.ok) {
        setChosen(value?.id ?? "");
        setMessage({ kind: "error", text: result.message });
      } else if (result.value.outcome === "conflict") {
        setChosen(value?.id ?? "");
        setMessage({ kind: "conflict", text: CONFLICT });
      } else setMessage(null);
      router.refresh();
    } finally {
      setPending(false);
    }
  };

  const shown = value ? (
    <Link href={`/items/${value.key}`} className="text-link">
      {value.key} {value.summary}
    </Link>
  ) : (
    <span className="text-muted">None</span>
  );
  return (
    <Detail label="Epic">
      {mayChoose && !inherited ? (
        <>
          <label htmlFor={selectId} className="sr-only">
            Epic
          </label>
          <select
            id={selectId}
            disabled={pending}
            value={chosen}
            onChange={(event) => void choose(event.target.value)}
            className={`max-w-full py-1 text-sm ${inputClass}`}
          >
            <option value="">None</option>
            {options.map((choice) => (
              <option key={choice.id} value={choice.id}>
                {choice.key} {choice.summary}
              </option>
            ))}
          </select>
          {value && (
            <p className="mt-1 text-xs">
              <Link href={`/items/${value.key}`} className="text-link">
                Open {value.key}
              </Link>
            </p>
          )}
        </>
      ) : (
        <span className="inline-block pt-1.5 break-words">
          {shown}
          {inherited && <span className="block text-xs text-muted">From its parent</span>}
        </span>
      )}
      <FieldMessage message={message} />
    </Detail>
  );
}

type SprintChoice = { id: string; name: string; state: string };

/**
 * The sprint an item is in (Phase 8 D2, D19): chosen among the active and planned sprints, or the
 * backlog, by people who can edit it. Moves go through the same command as the backlog's.
 */
export function SprintField({
  itemId,
  value,
  choices,
  mayChoose,
  inherited,
}: {
  itemId: string;
  value: SprintChoice | null;
  choices: SprintChoice[];
  mayChoose: boolean;
  /** A subtask shows its parent's sprint and can't choose (5.1). */
  inherited: boolean;
}) {
  const router = useRouter();
  const [message, setMessage] = useState<Message>(null);
  const [pending, setPending] = useState(false);
  const selectId = useId();
  const current = value && value.state !== "completed" ? value.id : "";

  const choose = async (sprintId: string) => {
    setPending(true);
    try {
      const result = await planItemsAction({
        itemIds: [itemId],
        sprintId: sprintId || null,
        position: null,
        requestKey: newRequestKey(),
      });
      const problem = !result.ok ? result.message : result.value.outcome === "refused" ? result.value.message : null;
      setMessage(problem ? { kind: "error", text: problem } : null);
      router.refresh();
    } finally {
      setPending(false);
    }
  };

  const shown = value ? (
    <>
      {value.name}
      {value.state === "active" && <span className="text-muted"> (running)</span>}
      {value.state === "completed" && <span className="text-muted"> (completed)</span>}
    </>
  ) : (
    <span className="text-muted">Backlog</span>
  );
  return (
    <Detail label="Sprint">
      {mayChoose && !inherited ? (
        <>
          <label htmlFor={selectId} className="sr-only">
            Sprint
          </label>
          <select
            id={selectId}
            disabled={pending}
            value={current}
            onChange={(event) => void choose(event.target.value)}
            className={`py-1 text-sm ${inputClass}`}
          >
            <option value="">Backlog</option>
            {choices.map((choice) => (
              <option key={choice.id} value={choice.id}>
                {choice.name}
                {choice.state === "active" ? " (running)" : ""}
              </option>
            ))}
          </select>
          {value?.state === "completed" && (
            <p className="mt-1 text-xs text-muted">Done in {value.name}, which has completed.</p>
          )}
        </>
      ) : (
        <span className="inline-block pt-1.5">
          {shown}
          {inherited && <span className="block text-xs text-muted">From its parent</span>}
        </span>
      )}
      <FieldMessage message={message} />
    </Detail>
  );
}
