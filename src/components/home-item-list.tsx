import Link from "next/link";

import { DateText } from "@/components/dates";
import { Empty, List } from "@/components/fields";
import { StatusLozenge } from "@/components/status-lozenge";
import type { StatusCategory } from "@/modules/workflows/workflow-rules";

export type ListedItem = {
  id: string;
  key: string;
  summary: string;
  statusName: string;
  statusCategory: StatusCategory;
  dueDate?: string | null;
};

/** Items as rows: key, summary and status. Used on Home and profiles (Phase 17). */
export function ItemRows({ rows, label, empty }: { rows: ListedItem[]; label: string; empty: string }) {
  if (rows.length === 0) return <Empty>{empty}</Empty>;
  return (
    <List label={label}>
      {rows.map((row) => (
        <li key={row.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5">
          <Link href={`/items/${row.key}`} className="text-link shrink-0 font-medium">
            {row.key}
          </Link>
          <span className="min-w-0 flex-1 break-words">{row.summary}</span>
          {row.dueDate && (
            <span className="text-sm text-muted">
              Due <DateText value={row.dueDate} />
            </span>
          )}
          <StatusLozenge name={row.statusName} category={row.statusCategory} />
        </li>
      ))}
    </List>
  );
}
