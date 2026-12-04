"use client";

import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import { ArrowDown, ArrowUp, GripVertical, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";

import { setProjectTypeFieldsAction } from "@/app/items/field-actions";
import {
  FIELD_TYPE_LABELS,
  MAX_FIELDS_PER_TYPE,
  mayBeRequired,
  type FieldType,
  type TypeFieldSetup,
} from "@/modules/fields/field-rules";
import type { ItemIcon } from "@/modules/work-items/item-rules";

import { buttonClass, inputClass } from "./fields";
import { TypeIcon } from "./item-icons";

type FieldChoice = { id: string; name: string; type: FieldType; help: string };
type ItemType = { id: string; name: string; icon: ItemIcon; level: string; fields: TypeFieldSetup };
type Message = { kind: "error" | "success"; text: string } | null;

function Row({
  index,
  count,
  field,
  required,
  onMove,
  onRequired,
  onRemove,
}: {
  index: number;
  count: number;
  field: FieldChoice;
  required: boolean;
  onMove: (to: number) => void;
  onRequired: (required: boolean) => void;
  onRemove: () => void;
}) {
  const { setNodeRef: setDragNode, setActivatorNodeRef, listeners, attributes, isDragging } = useDraggable({
    id: field.id,
  });
  const { setNodeRef: setDropNode, isOver } = useDroppable({ id: `row:${field.id}` });
  return (
    <li
      ref={(node) => {
        setDragNode(node);
        setDropNode(node);
      }}
      data-testid="type-field"
      className={`flex flex-wrap items-center gap-2 rounded-md border bg-raised px-2 py-1.5 ${
        isDragging ? "opacity-40" : ""
      } ${isOver && !isDragging ? "border-accent" : "border-line"}`}
    >
      <button
        type="button"
        ref={setActivatorNodeRef}
        {...listeners}
        {...attributes}
        aria-label={`Drag ${field.name}`}
        className="inline-flex min-h-6 min-w-6 cursor-grab items-center justify-center rounded text-muted hover:bg-hover"
      >
        <GripVertical aria-hidden size={16} />
      </button>
      <span className="min-w-32 flex-1 text-sm">
        <span className="font-medium">{field.name}</span>{" "}
        <span className="text-muted">({FIELD_TYPE_LABELS[field.type]})</span>
      </span>
      {mayBeRequired(field.type) && (
        <label className="flex items-center gap-1.5 text-sm">
          <input type="checkbox" checked={required} onChange={(event) => onRequired(event.target.checked)} />
          Required
          <span className="sr-only"> ({field.name})</span>
        </label>
      )}
      <div className="flex gap-1">
        <button
          type="button"
          disabled={index === 0}
          onClick={() => onMove(index - 1)}
          aria-label={`Move ${field.name} up`}
          className={buttonClass("secondary")}
        >
          <ArrowUp aria-hidden size={16} />
        </button>
        <button
          type="button"
          disabled={index === count - 1}
          onClick={() => onMove(index + 1)}
          aria-label={`Move ${field.name} down`}
          className={buttonClass("secondary")}
        >
          <ArrowDown aria-hidden size={16} />
        </button>
        <button
          type="button"
          onClick={onRemove}
          aria-label={`Remove ${field.name}`}
          className={buttonClass("secondary")}
        >
          <Trash2 aria-hidden size={16} />
        </button>
      </div>
    </li>
  );
}

/**
 * One item type's custom fields at a time (7.2, 7.3, Phase 10 D12): add, remove, reorder by drag or
 * with Move up and Move down, mark required, or copy another type's. Saved per type, checked against
 * the setup this screen showed.
 */
export function ProjectFieldsEditor({
  projectId,
  types,
  fields,
}: {
  projectId: string;
  types: ItemType[];
  fields: FieldChoice[];
}) {
  const router = useRouter();
  const [typeId, setTypeId] = useState(types[0]?.id ?? "");
  const type = types.find((candidate) => candidate.id === typeId);
  const shown = type?.fields ?? [];
  // The draft starts again whenever the type or what the server shows changes.
  const [draftFor, setDraftFor] = useState({ typeId, shown: JSON.stringify(shown) });
  const [draft, setDraft] = useState<TypeFieldSetup>(shown);
  if (draftFor.typeId !== typeId || draftFor.shown !== JSON.stringify(shown)) {
    setDraftFor({ typeId, shown: JSON.stringify(shown) });
    setDraft(shown);
  }
  const [adding, setAdding] = useState("");
  const [copyFrom, setCopyFrom] = useState("");
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<Message>(null);
  const typeSelect = useId();
  const addSelect = useId();
  const copySelect = useId();
  const dndId = useId();
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor),
  );
  const byId = new Map(fields.map((field) => [field.id, field]));
  const listed = draft.filter((entry) => byId.has(entry.fieldId));
  const available = fields.filter((field) => !draft.some((entry) => entry.fieldId === field.id));
  const changed = JSON.stringify(draft) !== JSON.stringify(shown);

  const move = (from: number, to: number) => {
    const next = [...listed];
    const [entry] = next.splice(from, 1);
    next.splice(to, 0, entry);
    setDraft(next);
  };
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over) return;
    const from = listed.findIndex((entry) => entry.fieldId === active.id);
    const to = listed.findIndex((entry) => `row:${entry.fieldId}` === over.id);
    if (from >= 0 && to >= 0 && from !== to) move(from, to);
  };
  const save = async () => {
    setPending(true);
    setMessage(null);
    try {
      const result = await setProjectTypeFieldsAction({ projectId, itemTypeId: typeId, shown, fields: listed });
      if (!result.ok) setMessage({ kind: "error", text: result.message });
      else {
        setMessage({ kind: "success", text: `Saved. ${type?.name ?? "This type"} now shows these fields.` });
        router.refresh();
      }
    } finally {
      setPending(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="max-w-md">
        <label htmlFor={typeSelect} className="mb-1 block text-sm font-medium">
          Item type
        </label>
        <select
          id={typeSelect}
          value={typeId}
          onChange={(event) => {
            setTypeId(event.target.value);
            setMessage(null);
          }}
          className={inputClass}
        >
          {types.map((candidate) => (
            <option key={candidate.id} value={candidate.id}>
              {candidate.name} ({candidate.fields.length === 1 ? "1 field" : `${candidate.fields.length} fields`})
            </option>
          ))}
        </select>
      </div>

      <section aria-labelledby="type-fields">
        <h3 id="type-fields" className="mb-2 flex items-center gap-2 font-semibold">
          {type && <TypeIcon icon={type.icon} name={type.name} decorative />}
          Fields on {type?.name ?? "this type"}
        </h3>
        {listed.length === 0 ? (
          <p className="text-sm text-muted">No custom fields on this type.</p>
        ) : (
          <DndContext id={dndId} sensors={sensors} onDragEnd={onDragEnd}>
            <ol aria-label={`Fields on ${type?.name ?? "this type"}`} className="space-y-1.5">
              {listed.map((entry, index) => (
                <Row
                  key={entry.fieldId}
                  index={index}
                  count={listed.length}
                  field={byId.get(entry.fieldId)!}
                  required={entry.required}
                  onMove={(to) => move(index, to)}
                  onRequired={(required) =>
                    setDraft(listed.map((other, i) => (i === index ? { ...other, required } : other)))
                  }
                  onRemove={() => setDraft(listed.filter((_, i) => i !== index))}
                />
              ))}
            </ol>
          </DndContext>
        )}
      </section>

      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-56">
          <label htmlFor={addSelect} className="mb-1 block text-sm font-medium">
            Add a field
          </label>
          <select id={addSelect} value={adding} onChange={(event) => setAdding(event.target.value)} className={inputClass}>
            <option value="">Choose a field</option>
            {available.map((field) => (
              <option key={field.id} value={field.id}>
                {field.name} ({FIELD_TYPE_LABELS[field.type]})
              </option>
            ))}
          </select>
        </div>
        <button
          type="button"
          disabled={!adding || listed.length >= MAX_FIELDS_PER_TYPE}
          onClick={() => {
            setDraft([...listed, { fieldId: adding, required: false }]);
            setAdding("");
          }}
          className={buttonClass("secondary")}
        >
          Add
        </button>
      </div>

      {types.length > 1 && (
        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-56">
            <label htmlFor={copySelect} className="mb-1 block text-sm font-medium">
              Copy from another type
            </label>
            <select
              id={copySelect}
              value={copyFrom}
              onChange={(event) => setCopyFrom(event.target.value)}
              className={inputClass}
            >
              <option value="">Choose a type</option>
              {types
                .filter((candidate) => candidate.id !== typeId)
                .map((candidate) => (
                  <option key={candidate.id} value={candidate.id}>
                    {candidate.name}
                  </option>
                ))}
            </select>
          </div>
          <button
            type="button"
            disabled={!copyFrom}
            onClick={() => {
              setDraft(types.find((candidate) => candidate.id === copyFrom)?.fields ?? []);
              setCopyFrom("");
            }}
            className={buttonClass("secondary")}
          >
            Copy
          </button>
        </div>
      )}

      <div aria-live="polite">
        {message && (
          <p
            role={message.kind === "error" ? "alert" : "status"}
            className={`rounded-md border-l-4 px-3 py-2 text-sm ${
              message.kind === "error" ? "border-danger bg-danger-soft" : "border-success bg-success-soft"
            }`}
          >
            {message.text}
          </p>
        )}
      </div>
      <button
        type="button"
        disabled={pending || !changed}
        onClick={() => void save()}
        className={buttonClass("primary")}
      >
        Save fields for {type?.name ?? "this type"}
      </button>
    </div>
  );
}
