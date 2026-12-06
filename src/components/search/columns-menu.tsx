"use client";

import { Columns3 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { buttonClass } from "@/components/button-kinds";

/**
 * Chooses the list's columns and their order, up to 20 (D16). The choice goes into the address, and
 * into a saved filter when it is saved.
 */
export function ColumnsMenu({
  offered,
  chosen,
  hrefFor,
}: {
  offered: { id: string; label: string }[];
  chosen: string[];
  /** The list's address without columns; `columns=` is added. */
  hrefFor: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState(chosen);
  const move = (index: number, by: number) => {
    const next = [...picked];
    const [column] = next.splice(index, 1);
    next.splice(index + by, 0, column);
    setPicked(next);
  };
  const apply = () => {
    setOpen(false);
    router.push(`${hrefFor}${hrefFor.includes("?") ? "&" : "?"}columns=${picked.join(",")}`);
  };
  const label = (id: string) => offered.find((column) => column.id === id)?.label ?? id;

  return (
    <div className="relative">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={buttonClass("secondary")}>
        <Columns3 aria-hidden size={16} />
        Columns
      </button>
      {open && (
        <div
          role="dialog"
          aria-label="Columns"
          className="absolute right-0 z-20 mt-1 w-80 max-w-[90vw] rounded-md border border-line bg-raised p-3 shadow-lg"
        >
          <fieldset>
            <legend className="mb-2 text-sm font-semibold">Shown, in order ({picked.length} of 20)</legend>
            <ol className="mb-3 space-y-1 text-sm">
              {picked.map((id, index) => (
                <li key={id} className="flex items-center gap-1">
                  <span className="flex-1">{label(id)}</span>
                  <button type="button" disabled={index === 0} onClick={() => move(index, -1)} className={buttonClass("quiet", "min-h-7 px-2")}>
                    Up<span className="sr-only"> {label(id)}</span>
                  </button>
                  <button
                    type="button"
                    disabled={index === picked.length - 1}
                    onClick={() => move(index, 1)}
                    className={buttonClass("quiet", "min-h-7 px-2")}
                  >
                    Down<span className="sr-only"> {label(id)}</span>
                  </button>
                </li>
              ))}
            </ol>
          </fieldset>
          <fieldset className="max-h-60 overflow-y-auto">
            <legend className="mb-1 text-sm font-semibold">Fields</legend>
            {offered.map((column) => (
              <label key={column.id} className="flex min-h-7 items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={picked.includes(column.id)}
                  disabled={!picked.includes(column.id) && picked.length >= 20}
                  onChange={() =>
                    setPicked(picked.includes(column.id) ? picked.filter((id) => id !== column.id) : [...picked, column.id])
                  }
                />
                {column.label}
              </label>
            ))}
          </fieldset>
          <div className="mt-3 flex gap-2">
            <button type="button" onClick={apply} disabled={picked.length === 0} className={buttonClass("primary")}>
              Apply
            </button>
            <button type="button" onClick={() => setOpen(false)} className={buttonClass("secondary")}>
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
