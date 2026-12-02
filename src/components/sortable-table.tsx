"use client";

import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import { useState, type ReactNode } from "react";

import { compareCells } from "./compare-cells";

export type SortableRow = { id: string; cells: ReactNode[]; keys: string[] };

/**
 * A table whose columns sort on request (Phase 3, D10). Sorting changes only what this reader sees.
 * On a narrow screen it scrolls sideways in its own box (D12).
 */
export function SortableTable({
  label,
  headers,
  rows,
}: {
  label: string;
  headers: string[];
  rows: SortableRow[];
}) {
  const [sort, setSort] = useState<{ column: number; down: boolean }>();
  const order = rows.map((row, index) => ({ ...row, index }));
  if (sort) {
    order.sort((a, b) => {
      const result = compareCells(a.keys[sort.column], b.keys[sort.column]);
      return (sort.down ? -result : result) || a.index - b.index;
    });
  }
  const next = (column: number) => {
    if (sort?.column !== column) setSort({ column, down: false });
    else setSort(sort.down ? undefined : { column, down: true });
  };

  return (
    <div className="overflow-x-auto rounded-lg border border-line" tabIndex={0} role="region" aria-label={label}>
      <table className="w-full text-left text-sm">
        <thead className="bg-sidebar">
          <tr>
            {headers.map((header, column) => {
              const sorted = sort?.column === column;
              const Icon = sorted ? (sort.down ? ArrowDown : ArrowUp) : ArrowUpDown;
              return (
                <th
                  key={header}
                  scope="col"
                  aria-sort={sorted ? (sort.down ? "descending" : "ascending") : "none"}
                  className="border-b border-line px-3 py-2 font-semibold whitespace-nowrap"
                >
                  <button
                    type="button"
                    onClick={() => next(column)}
                    className="inline-flex min-h-6 items-center gap-1 rounded hover:text-accent"
                  >
                    {header}
                    <Icon aria-hidden size={14} className="text-muted" />
                    <span className="sr-only">, sort</span>
                  </button>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {order.map((row) => (
            <tr key={row.id} className="hover:bg-hover">
              {row.cells.map((cell, column) => (
                <td key={headers[column]} className="px-3 py-2 align-top">
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
