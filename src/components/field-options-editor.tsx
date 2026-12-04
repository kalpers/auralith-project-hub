"use client";

import { ArrowDown, ArrowUp, Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { saveFieldOptionsAction } from "@/app/items/field-actions";
import { MAX_OPTION_NAME, MAX_OPTIONS } from "@/modules/fields/field-rules";

import { buttonClass, inputClass } from "./fields";

type Option = { key: string; id: string | null; name: string; retired: boolean };
type Message = { kind: "error" | "success"; text: string } | null;

/**
 * A choice field's options, in order (Phase 10 D3): rename, move, add, retire and restore. Options
 * are never deleted, so items keep their values. Saved together.
 */
export function FieldOptionsEditor({
  fieldId,
  fieldName,
  version,
  options: initial,
}: {
  fieldId: string;
  fieldName: string;
  version: number;
  options: { id: string; name: string; retired: boolean }[];
}) {
  const router = useRouter();
  const [options, setOptions] = useState<Option[]>(() => initial.map((option) => ({ key: option.id, ...option })));
  const [added, setAdded] = useState(0);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<Message>(null);

  const change = (index: number, patch: Partial<Option>) =>
    setOptions(options.map((option, i) => (i === index ? { ...option, ...patch } : option)));
  const swap = (index: number, other: number) => {
    const next = [...options];
    [next[index], next[other]] = [next[other], next[index]];
    setOptions(next);
  };
  const save = async () => {
    setPending(true);
    setMessage(null);
    try {
      const result = await saveFieldOptionsAction({
        fieldId,
        version,
        options: options.map(({ id, name, retired }) => ({ id, name, retired })),
      });
      if (!result.ok) setMessage({ kind: "error", text: result.message });
      else {
        setMessage({ kind: "success", text: "Options saved." });
        router.refresh();
      }
    } finally {
      setPending(false);
    }
  };

  return (
    <fieldset className="my-3 w-full max-w-xl rounded-md border border-line px-3 py-2">
      <legend className="px-1 text-sm font-semibold">Options of {fieldName}</legend>
      {options.length === 0 && <p className="text-sm text-muted">No options yet.</p>}
      <ol className="space-y-1.5">
        {options.map((option, index) => (
          <li key={option.key} className="flex flex-wrap items-center gap-1.5">
            <label className="min-w-40 flex-1 text-sm">
              <span className="sr-only">Option {index + 1}</span>
              <input
                value={option.name}
                maxLength={MAX_OPTION_NAME}
                onChange={(event) => change(index, { name: event.target.value })}
                className={`py-1 ${inputClass} ${option.retired ? "text-muted line-through" : ""}`}
              />
            </label>
            <button
              type="button"
              disabled={index === 0}
              onClick={() => swap(index, index - 1)}
              aria-label={`Move ${option.name || `option ${index + 1}`} up`}
              className={buttonClass("secondary")}
            >
              <ArrowUp aria-hidden size={16} />
            </button>
            <button
              type="button"
              disabled={index === options.length - 1}
              onClick={() => swap(index, index + 1)}
              aria-label={`Move ${option.name || `option ${index + 1}`} down`}
              className={buttonClass("secondary")}
            >
              <ArrowDown aria-hidden size={16} />
            </button>
            {option.id === null ? (
              <button
                type="button"
                onClick={() => setOptions(options.filter((_, i) => i !== index))}
                className={buttonClass("secondary")}
              >
                Remove
              </button>
            ) : (
              <button
                type="button"
                onClick={() => change(index, { retired: !option.retired })}
                className={buttonClass("secondary")}
              >
                {option.retired ? `Restore ${option.name}` : `Retire ${option.name}`}
              </button>
            )}
          </li>
        ))}
      </ol>
      <div className="mt-2 flex flex-wrap gap-2">
        <button
          type="button"
          disabled={options.length >= MAX_OPTIONS}
          onClick={() => {
            setAdded(added + 1);
            setOptions([...options, { key: `new-${added + 1}`, id: null, name: "", retired: false }]);
          }}
          className={buttonClass("secondary")}
        >
          <Plus aria-hidden size={16} />
          Add option
        </button>
        <button type="button" disabled={pending} onClick={() => void save()} className={buttonClass("primary")}>
          Save options
        </button>
      </div>
      <div aria-live="polite">
        {message && (
          <p
            role={message.kind === "error" ? "alert" : "status"}
            className={`mt-2 rounded-md border-l-4 px-3 py-2 text-sm ${
              message.kind === "error" ? "border-danger bg-danger-soft" : "border-success bg-success-soft"
            }`}
          >
            {message.text}
          </p>
        )}
      </div>
    </fieldset>
  );
}
