"use client";

import type { QuickFilterView } from "@/modules/filters/saved-filters";

/**
 * A project's saved filters as quick filters on its board and backlog (4.5, Phase 14 D22), next to
 * the built-in ones. Combined with the others by "and". One that can't run is offered disabled, with
 * its error for the project's administrators.
 */
export function SavedQuickFilters({
  filters,
  chosen,
  onChange,
}: {
  filters: QuickFilterView[];
  chosen: string[];
  onChange: (saved: string[]) => void;
}) {
  return (
    <>
      {filters.map((filter) => {
        const on = chosen.includes(filter.id);
        return (
          <button
            key={filter.id}
            type="button"
            aria-pressed={on}
            disabled={filter.error !== null && !on}
            title={filter.error ?? undefined}
            onClick={() => onChange(on ? chosen.filter((id) => id !== filter.id) : [...chosen, filter.id])}
            className={`min-h-9 rounded-full border px-3 text-sm disabled:cursor-not-allowed disabled:opacity-50 ${
              on ? "border-accent bg-accent-soft font-semibold text-accent" : "border-line hover:bg-hover"
            }`}
          >
            {filter.name}
            {filter.error && <span className="sr-only">, can&apos;t run: {filter.error}</span>}
          </button>
        );
      })}
    </>
  );
}
