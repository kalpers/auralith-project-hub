"use client";

import type { JSONContent } from "@tiptap/core";
import { X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";

import { saveCustomFieldAction } from "@/app/items/field-actions";
import {
  mayBeRequired,
  sameValue,
  type FieldType,
  type FieldValue,
} from "@/modules/fields/field-rules";
import type { RichText as Document } from "@/modules/work-items/content";

import { formatDay } from "./dates";
import { isEmptyDoc, RichTextEditor, type ImageUploads } from "./editor/rich-text-editor";
import { Badge, buttonClass, inputClass } from "./fields";
import {
  ChangedElsewhere,
  CONFLICT,
  CONFLICT_EDITING,
  Detail,
  EditButton,
  FieldMessage,
  leftOutMessage,
  SaveCancel,
  type Message,
} from "./item-fields";
import { fromLocalInput, LocalTime, toLocalInput } from "./local-time";
import { PersonPicker } from "./person-picker";
import { RichText } from "./rich-text";

type Option = { id: string; name: string; retired?: boolean };
export type CustomField = {
  id: string;
  name: string;
  type: FieldType;
  help: string;
  required: boolean;
  value: FieldValue;
  options: Option[];
};
type People = Record<string, { name: string; active: boolean }>;

const list = (value: FieldValue): string[] =>
  value === null ? [] : Array.isArray(value) ? value : [value as string];

/** A value as read on the item screen (Phase 10 D7). */
function Shown({
  field,
  value,
  people,
  names,
}: {
  field: CustomField;
  value: FieldValue;
  people: People;
  names: Record<string, string>;
}) {
  if (value === null) {
    return field.type === "checkbox" ? <span>No</span> : <span className="text-muted">None</span>;
  }
  switch (field.type) {
    case "checkbox":
      return <span>Yes</span>;
    case "url":
      return (
        <a href={value as string} target="_blank" rel="noopener noreferrer nofollow" className="break-all text-link">
          {value as string}
        </a>
      );
    case "date":
      return <span>{formatDay(value as string)}</span>;
    case "date-time":
      return <LocalTime value={value as string} />;
    case "long-text":
      return <RichText doc={value as Document} names={names} label={field.name} />;
    case "single-choice":
    case "multiple-choice":
      return (
        <span className="flex flex-wrap gap-1">
          {list(value).map((id) => {
            const option = field.options.find((candidate) => candidate.id === id);
            return (
              <Badge key={id}>
                {option?.name ?? "Unknown"}
                {option?.retired ? " (retired)" : ""}
              </Badge>
            );
          })}
        </span>
      );
    case "person":
    case "people":
      return (
        <span>
          {list(value)
            .map((id) => `${people[id]?.name ?? "Someone"}${people[id] && !people[id].active ? " (deactivated)" : ""}`)
            .join(", ")}
        </span>
      );
    default:
      return <span className="break-words">{String(value)}</span>;
  }
}

/** Chosen people, removable, with a picker to add more (Phase 10 D8). */
function PeopleInput({
  label,
  projectId,
  itemId,
  chosen,
  names,
  single,
  onChange,
}: {
  label: string;
  projectId: string;
  itemId?: string;
  chosen: string[];
  names: Record<string, string>;
  single: boolean;
  onChange: (ids: string[], names: Record<string, string>) => void;
}) {
  return (
    <div className="w-full">
      {chosen.length > 0 && (
        <ul aria-label={label} className="mb-2 flex flex-wrap gap-1.5">
          {chosen.map((id) => (
            <li key={id} className="inline-flex items-center gap-1 rounded-full border border-line py-0.5 pr-1 pl-2.5 text-sm">
              {names[id] ?? "Someone"}
              <button
                type="button"
                aria-label={`Remove ${names[id] ?? "this person"}`}
                title={`Remove ${names[id] ?? "this person"}`}
                onClick={() => onChange(chosen.filter((other) => other !== id), names)}
                className="inline-flex size-6 items-center justify-center rounded-full hover:bg-hover"
              >
                <X aria-hidden size={14} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {(!single || chosen.length === 0) && (
        <PersonPicker
          kind="field"
          projectId={projectId}
          itemId={itemId}
          label={single ? label : `Add to ${label}`}
          exclude={chosen}
          onPick={(person) =>
            onChange(single ? [person.id] : [...chosen, person.id], { ...names, [person.id]: person.name })
          }
        />
      )}
    </div>
  );
}

/**
 * An editor for one value, by type (Phase 10 D7). Used while editing on the item screen and in the
 * create form. Date and time are entered in the reader's time zone and sent as an instant.
 */
export function FieldInput({
  field,
  value,
  onChange,
  projectId,
  itemId,
  names,
  onNames,
  autoFocus = false,
  showLabel = false,
  uploads,
}: {
  field: CustomField;
  value: FieldValue;
  onChange: (value: FieldValue) => void;
  projectId: string;
  itemId?: string;
  names: Record<string, string>;
  onNames: (names: Record<string, string>) => void;
  autoFocus?: boolean;
  showLabel?: boolean;
  /** Images in long text (Phase 11 D16, D18). */
  uploads?: ImageUploads;
}) {
  const inputId = useId();
  const label = (
    <label htmlFor={inputId} className={showLabel ? "mb-1 block text-sm font-medium" : "sr-only"}>
      {field.name}
      {showLabel && field.required && mayBeRequired(field.type) ? " (required)" : showLabel ? " (optional)" : ""}
    </label>
  );
  const text = (type: string, props: Record<string, unknown> = {}) => (
    <>
      {label}
      <input
        id={inputId}
        type={type}
        autoFocus={autoFocus}
        autoComplete="off"
        value={typeof value === "string" ? value : ""}
        onChange={(event) => onChange(event.target.value === "" ? null : event.target.value)}
        className={`py-1 text-sm ${inputClass}`}
        {...props}
      />
    </>
  );
  switch (field.type) {
    case "short-text":
      return text("text", { maxLength: 255 });
    case "url":
      return text("url", { maxLength: 2000, placeholder: "https://" });
    case "number":
      return text("text", { inputMode: "decimal", maxLength: 18 });
    case "date":
      return text("date");
    case "date-time":
      return (
        <>
          {label}
          <input
            id={inputId}
            type="datetime-local"
            autoFocus={autoFocus}
            value={toLocalInput(value as string | null)}
            onChange={(event) => onChange(fromLocalInput(event.target.value))}
            className={`py-1 text-sm ${inputClass}`}
          />
        </>
      );
    case "long-text":
      return (
        <div className="w-full">
          {showLabel && <p className="mb-1 text-sm font-medium">{field.name}{field.required ? " (required)" : " (optional)"}</p>}
          <RichTextEditor
            initial={(value as Document | null) ?? null}
            names={names}
            projectId={projectId}
            label={field.name}
            onChange={(doc: JSONContent) => onChange(isEmptyDoc(doc) ? null : (doc as Document))}
            uploads={uploads}
          />
        </div>
      );
    case "checkbox":
      return (
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            autoFocus={autoFocus}
            checked={value === true}
            onChange={(event) => onChange(event.target.checked ? true : null)}
          />
          {field.name}
        </label>
      );
    case "single-choice":
      return (
        <>
          {label}
          <select
            id={inputId}
            autoFocus={autoFocus}
            value={(value as string | null) ?? ""}
            onChange={(event) => onChange(event.target.value || null)}
            className={`py-1 text-sm ${inputClass}`}
          >
            <option value="" disabled={field.required && value !== null}>
              None
            </option>
            {field.options.map((option) => (
              <option key={option.id} value={option.id} disabled={option.retired}>
                {option.name}
                {option.retired ? " (retired)" : ""}
              </option>
            ))}
          </select>
        </>
      );
    case "multiple-choice": {
      const chosen = list(value);
      return (
        <fieldset className="w-full">
          <legend className={showLabel ? "mb-1 text-sm font-medium" : "sr-only"}>
            {field.name}
            {showLabel ? (field.required ? " (required)" : " (optional)") : ""}
          </legend>
          {field.options.length === 0 && <p className="text-sm text-muted">No options yet.</p>}
          {field.options.map((option) => (
            <label key={option.id} className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={chosen.includes(option.id)}
                disabled={option.retired && !chosen.includes(option.id)}
                onChange={(event) => {
                  const next = event.target.checked
                    ? [...chosen, option.id]
                    : chosen.filter((id) => id !== option.id);
                  onChange(next.length === 0 ? null : next.sort());
                }}
              />
              {option.name}
              {option.retired ? " (retired)" : ""}
            </label>
          ))}
        </fieldset>
      );
    }
    case "person":
    case "people":
      return (
        <PeopleInput
          label={field.name}
          projectId={projectId}
          itemId={itemId}
          chosen={list(value)}
          names={names}
          single={field.type === "person"}
          onChange={(ids, next) => {
            onNames(next);
            onChange(ids.length === 0 ? null : field.type === "person" ? ids[0] : [...ids].sort());
          }}
        />
      );
  }
}

/** One custom field on the item screen, edited in place (Phase 10 D9, D17). */
function CustomFieldRow({
  itemId,
  projectId,
  field,
  people,
  mentionNames,
  mayEdit,
  uploads,
}: {
  itemId: string;
  projectId: string;
  field: CustomField;
  people: People;
  mentionNames: Record<string, string>;
  mayEdit: boolean;
  uploads?: ImageUploads;
}) {
  const router = useRouter();
  const [baseline, setBaseline] = useState<{ value: FieldValue } | null>(null);
  const [draft, setDraft] = useState<FieldValue>(null);
  const [names, setNames] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<Message>(null);
  const [pending, setPending] = useState(false);
  const editing = baseline !== null;
  const changedElsewhere = editing && !sameValue(field.type, baseline.value, field.value);
  const empty = field.value === null;
  const missing = field.required && empty && mayBeRequired(field.type);

  const save = async (shown: FieldValue, value: FieldValue) => {
    setPending(true);
    try {
      const result = await saveCustomFieldAction({ itemId, fieldId: field.id, shown, value });
      if (!result.ok) {
        setMessage({ kind: "error", text: result.message });
        return false;
      }
      router.refresh();
      if (result.value.outcome === "conflict") {
        setMessage({ kind: "conflict", text: editing ? CONFLICT_EDITING : CONFLICT });
        if (editing) setBaseline({ value: result.value.current });
        return false;
      }
      setMessage(leftOutMessage(result.value.imagesLeftOut));
      return true;
    } finally {
      setPending(false);
    }
  };
  const begin = () => {
    setMessage(null);
    setDraft(field.value);
    setNames({
      ...mentionNames,
      ...Object.fromEntries(Object.entries(people).map(([id, person]) => [id, person.name])),
    });
    setBaseline({ value: field.value });
  };

  // A checkbox and a single choice save when changed, as type and priority do.
  const immediate = field.type === "checkbox" || field.type === "single-choice";
  const shown = <Shown field={field} value={field.value} people={people} names={mentionNames} />;

  return (
    <Detail label={field.name}>
      {mayEdit && immediate ? (
        <FieldInput
          field={field}
          value={field.value}
          projectId={projectId}
          itemId={itemId}
          names={names}
          onNames={setNames}
          onChange={(value) => void save(field.value, value)}
        />
      ) : editing ? (
        <>
          <FieldInput
            field={field}
            value={draft}
            onChange={setDraft}
            projectId={projectId}
            itemId={itemId}
            names={names}
            onNames={setNames}
            autoFocus
            uploads={uploads}
          />
          <ChangedElsewhere show={changedElsewhere} />
          <div className="flex flex-wrap gap-2">
            <SaveCancel
              pending={pending}
              onSave={async () => {
                if (await save(baseline.value, draft)) setBaseline(null);
              }}
              onCancel={() => setBaseline(null)}
            />
            {baseline.value !== null && !field.required && (
              <button
                type="button"
                disabled={pending}
                className={`mt-2 ${buttonClass("quiet")}`}
                onClick={async () => {
                  if (await save(baseline.value, null)) setBaseline(null);
                }}
              >
                Clear
              </button>
            )}
          </div>
        </>
      ) : (
        <div className="flex items-start gap-1">
          <div className="min-w-0 flex-1 pt-1.5">{shown}</div>
          {mayEdit && <EditButton label={`Edit ${field.name}`} onClick={begin} />}
        </div>
      )}
      {missing && (
        <p className="mt-1">
          <Badge kind="warning">Required</Badge>
        </p>
      )}
      {field.help && <p className="mt-1 text-xs text-muted">{field.help}</p>}
      <FieldMessage message={message} />
    </Detail>
  );
}

/** An item's custom fields in its details, in the project's order for its type (7.2, Phase 10 D17). */
export function CustomFieldRows({
  itemId,
  projectId,
  fields,
  people,
  mentionNames,
  mayEdit,
  uploads,
}: {
  itemId: string;
  projectId: string;
  fields: CustomField[];
  people: People;
  mentionNames: Record<string, string>;
  mayEdit: boolean;
  uploads?: ImageUploads;
}) {
  return (
    <>
      {fields.map((field) => (
        <CustomFieldRow
          // A change elsewhere starts an immediate field afresh, as type and priority do.
          key={`${field.id}-${JSON.stringify(field.value)}`}
          itemId={itemId}
          projectId={projectId}
          field={field}
          people={people}
          mentionNames={mentionNames}
          mayEdit={mayEdit}
          uploads={uploads}
        />
      ))}
    </>
  );
}

/**
 * A new item's custom fields in the create form (7.3, Phase 10 D17): the chosen type's fields,
 * required ones marked, sent together as one JSON object.
 */
export function CreateFormFields({
  projectId,
  fields,
  uploads,
}: {
  projectId: string;
  fields: CustomField[];
  uploads?: ImageUploads;
}) {
  const [values, setValues] = useState<Record<string, FieldValue>>({});
  const [names, setNames] = useState<Record<string, string>>({});
  const shown = Object.fromEntries(
    fields.flatMap((field) => (values[field.id] !== undefined && values[field.id] !== null ? [[field.id, values[field.id]]] : [])),
  );
  return (
    <>
      {fields.map((field) => (
        <div key={field.id} className="w-full max-w-md">
          <FieldInput
            field={field}
            value={values[field.id] ?? null}
            onChange={(value) => setValues((current) => ({ ...current, [field.id]: value }))}
            projectId={projectId}
            names={names}
            onNames={setNames}
            showLabel
            uploads={uploads}
          />
          {field.help && <p className="mt-1 text-sm text-muted">{field.help}</p>}
        </div>
      ))}
      <input type="hidden" name="customFields" value={JSON.stringify(shown)} />
    </>
  );
}
