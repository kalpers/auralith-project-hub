"use client";

import { ArrowDown, ArrowUp, ArrowUpDown, Lock, PencilLine } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { buttonClass } from "@/components/button-kinds";
import { DateText } from "@/components/dates";
import { PriorityLabel, TypeIcon } from "@/components/item-icons";
import { StatusLozenge } from "@/components/status-lozenge";
import type { ResultRow } from "@/modules/search/item-search";

export type ListColumn = {
  id: string;
  label: string;
  /** Where its header sorts to, or null when it doesn't sort (D8). */
  href: string | null;
  sorted: "ascending" | "descending" | null;
};

/** A row as the search returns it. */
export type ListRow = ResultRow;

/** One cell of a result row, also used by the dashboard list gadget (Phase 16 D19). */
export function ResultCell({ column, row, openHref }: { column: string; row: ListRow; openHref: string }) {
  switch (column) {
    case "key":
      return (
        <Link href={openHref} scroll={false} className="text-link whitespace-nowrap">
          {row.key}
        </Link>
      );
    case "project":
      return <>{row.projectKey}</>;
    case "type":
      return <TypeIcon icon={row.typeIcon} name={row.typeName} />;
    case "summary":
      return (
        <Link href={openHref} scroll={false} className="break-words hover:text-accent">
          {row.summary}
        </Link>
      );
    case "status":
      return <StatusLozenge name={row.statusName} category={row.statusCategory} />;
    case "resolution":
      return <>{row.resolutionName ?? ""}</>;
    case "priority":
      return <PriorityLabel rank={row.priorityRank} name={row.priorityName} />;
    case "assignee":
      return row.assigneeName ? <>{row.assigneeName}</> : <span className="text-muted">Unassigned</span>;
    case "reporter":
      return <>{row.reporterName}</>;
    case "label":
      return <>{row.labels.join(", ")}</>;
    case "sprint":
      return <>{row.sprintName ?? ""}</>;
    case "component":
      return <>{row.components.join(", ")}</>;
    case "fix version":
      return <>{row.fixVersions.join(", ")}</>;
    case "affects version":
      return <>{row.affectsVersions.join(", ")}</>;
    case "parent":
      return row.parentKey ? <Link href={`/items/${row.parentKey}`} className="text-link">{row.parentKey}</Link> : null;
    case "epic":
      return row.epicKey ? <Link href={`/items/${row.epicKey}`} className="text-link">{row.epicKey}</Link> : null;
    case "restricted":
      return row.restricted ? (
        <span className="inline-flex items-center gap-1">
          <Lock aria-hidden size={14} />
          Restricted
        </span>
      ) : null;
    case "estimate":
      return <>{row.estimate ?? ""}</>;
    case "due":
      return <DateText value={row.dueDate} />;
    case "start":
      return <DateText value={row.startDate} />;
    case "created":
      return <DateText value={row.createdAt} />;
    case "updated":
      return <DateText value={row.updatedAt} />;
    default:
      return column.startsWith("field:") ? <>{row.custom[column.slice(6)] ?? ""}</> : null;
  }
}

/**
 * The results of a filter (8.5, D14 to D18): chosen columns, sorting headers, a checkbox per row for
 * a bulk edit (8.6), and a row opens the side panel. With the panel open, the up and down arrow keys
 * move it between rows.
 */
export function ResultsList({
  columns,
  rows,
  baseHref,
  openKey,
  total,
  bulkAllHref,
}: {
  columns: ListColumn[];
  rows: ListRow[];
  /** This list's address, to which `open=KEY` is added. */
  baseHref: string;
  openKey: string | null;
  total: number;
  /** Bulk edit every result, up to 1,000. */
  bulkAllHref: string;
}) {
  const router = useRouter();
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const hrefFor = (key: string) => `${baseHref}${baseHref.includes("?") ? "&" : "?"}open=${encodeURIComponent(key)}`;
  const allChosen = rows.length > 0 && rows.every((row) => chosen.has(row.id));

  useEffect(() => {
    if (!openKey) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      const target = event.target as HTMLElement | null;
      if (target && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))) return;
      const at = rows.findIndex((row) => row.key === openKey);
      const next = rows[at + (event.key === "ArrowDown" ? 1 : -1)];
      if (!next) return;
      event.preventDefault();
      router.replace(hrefFor(next.key), { scroll: false });
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  });

  const toggle = (id: string) =>
    setChosen((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center gap-3 text-sm">
        <span aria-live="polite">{chosen.size === 0 ? "No items chosen" : `${chosen.size} chosen`}</span>
        <Link
          href={chosen.size > 0 ? `/bulk/new?ids=${[...chosen].join(",")}` : bulkAllHref}
          className={buttonClass("secondary")}
        >
          <PencilLine aria-hidden size={16} />
          {chosen.size > 0 ? `Bulk edit ${chosen.size} chosen` : `Bulk edit all ${total > 1000 ? "(first 1,000)" : total}`}
        </Link>
      </div>
      <div className="relative overflow-x-auto rounded-lg border border-line" tabIndex={0} role="region" aria-label="Results">
        <table className="w-full text-left text-sm">
          <thead className="bg-sidebar">
            <tr>
              <th scope="col" className="w-8 border-b border-line px-3 py-2">
                <input
                  type="checkbox"
                  aria-label="Choose every item on this page"
                  checked={allChosen}
                  onChange={() => setChosen(allChosen ? new Set() : new Set(rows.map((row) => row.id)))}
                />
              </th>
              {columns.map((column) => {
                const Icon = column.sorted === "descending" ? ArrowDown : column.sorted === "ascending" ? ArrowUp : ArrowUpDown;
                return (
                  <th
                    key={column.id}
                    scope="col"
                    aria-sort={column.sorted ?? (column.href ? "none" : undefined)}
                    className="border-b border-line px-3 py-2 font-semibold whitespace-nowrap"
                  >
                    {column.href ? (
                      <Link href={column.href} className="inline-flex min-h-6 items-center gap-1 rounded hover:text-accent">
                        {column.label}
                        <Icon aria-hidden size={14} className="text-muted" />
                        <span className="sr-only">, sort</span>
                      </Link>
                    ) : (
                      column.label
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.map((row) => (
              <tr
                key={row.id}
                aria-current={row.key === openKey ? "true" : undefined}
                className={row.key === openKey ? "bg-accent-soft" : "hover:bg-hover"}
              >
                <td className="px-3 py-2 align-top">
                  <input
                    type="checkbox"
                    aria-label={`Choose ${row.key}`}
                    checked={chosen.has(row.id)}
                    onChange={() => toggle(row.id)}
                  />
                </td>
                {columns.map((column) => (
                  <td key={column.id} className={`px-3 py-2 align-top ${column.id === "summary" ? "min-w-48" : ""}`}>
                    <ResultCell column={column.id} row={row} openHref={hrefFor(row.key)} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
