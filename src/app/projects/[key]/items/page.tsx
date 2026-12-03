import { ArrowDown, ArrowUp, ArrowUpDown, Plus } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";

import { DateText } from "@/components/dates";
import { Empty, LinkButton } from "@/components/fields";
import { PriorityLabel, TypeIcon } from "@/components/item-icons";
import { LiveRefresh } from "@/components/live-refresh";
import { Page } from "@/components/signed-in-page";
import { StatusLozenge } from "@/components/status-lozenge";
import { requirePageAccount } from "@/http/current-actor";
import { loadItemsPage, pageKey, pageSort } from "@/http/page-data";
import type { ListSort } from "@/modules/work-items/item-rules";

export const metadata: Metadata = { title: "Items" };

const COLUMNS: { sort: ListSort; label: string }[] = [
  { sort: "key", label: "Key" },
  { sort: "type", label: "Type" },
  { sort: "summary", label: "Summary" },
  { sort: "status", label: "Status" },
  { sort: "priority", label: "Priority" },
  { sort: "assignee", label: "Assignee" },
  { sort: "reporter", label: "Reporter" },
  { sort: "due", label: "Due" },
  { sort: "updated", label: "Updated" },
];

/**
 * A project's items, for anyone who can browse it: only items the reader can view are listed or
 * counted (D26). Kept current by the project's live stream (D17).
 */
export default async function ItemsPage({
  params,
  searchParams,
}: {
  params: Promise<{ key: string }>;
  searchParams: Promise<{ sort?: string | string[]; order?: string | string[]; page?: string | string[] }>;
}) {
  const { actor } = await requirePageAccount();
  const key = pageKey((await params).key);
  const query = await searchParams;
  const chosen = pageSort(query.sort, query.order, query.page);
  const { project, list } = await loadItemsPage(actor, key, chosen);
  const mayCreate = list.permissions.includes("items.create");
  const base = `/projects/${project.key}/items`;
  const address = (sort: ListSort, descending: boolean, page = 1) =>
    `${base}?sort=${sort}&order=${descending ? "desc" : "asc"}${page > 1 ? `&page=${page}` : ""}`;

  return (
    <Page
      title="Items"
      width="wide"
      sidebar={{
        project: {
          key: project.key,
          name: project.name,
          color: project.color,
          mayAdminister: project.permissions.includes("project.administer"),
          board: project.template !== "basic",
        },
      }}
      actions={
        mayCreate && (
          <LinkButton kind="primary" href={`/projects/${project.key}/items/new`}>
            <Plus aria-hidden size={16} />
            Create item
          </LinkButton>
        )
      }
    >
      <LiveRefresh topic={{ project: project.id }} />
      <p className="mb-3 text-sm text-muted" aria-live="polite">
        {list.total === 1 ? "1 item" : `${list.total} items`}
      </p>
      {list.total === 0 ? (
        <Empty>
          No items yet.
          {mayCreate && " Create the first one with Create item."}
        </Empty>
      ) : (
        <div
          className="relative overflow-x-auto rounded-lg border border-line"
          tabIndex={0}
          role="region"
          aria-label="Items"
        >
          <table className="w-full text-left text-sm">
            <thead className="bg-sidebar">
              <tr>
                {COLUMNS.map((column) => {
                  const sorted = chosen.sort === column.sort;
                  const Icon = sorted ? (chosen.descending ? ArrowDown : ArrowUp) : ArrowUpDown;
                  return (
                    <th
                      key={column.sort}
                      scope="col"
                      aria-sort={sorted ? (chosen.descending ? "descending" : "ascending") : "none"}
                      className="border-b border-line px-3 py-2 font-semibold whitespace-nowrap"
                    >
                      <Link
                        href={address(column.sort, sorted ? !chosen.descending : false)}
                        className="inline-flex min-h-6 items-center gap-1 rounded hover:text-accent"
                      >
                        {column.label}
                        <Icon aria-hidden size={14} className="text-muted" />
                        <span className="sr-only">, sort</span>
                      </Link>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {list.items.map((item) => (
                <tr key={item.id} className="hover:bg-hover">
                  <td className="px-3 py-2 whitespace-nowrap">
                    <Link href={`/items/${item.key}`} className="text-link">
                      {item.key}
                    </Link>
                  </td>
                  <td className="px-3 py-2">
                    <TypeIcon icon={item.typeIcon} name={item.typeName} />
                  </td>
                  <td className="min-w-48 px-3 py-2">
                    <Link href={`/items/${item.key}`} className="break-words hover:text-accent">
                      {item.summary}
                    </Link>
                  </td>
                  <td className="px-3 py-2">
                    <StatusLozenge name={item.statusName} category={item.statusCategory} />
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    <PriorityLabel rank={item.priorityRank} name={item.priorityName} />
                  </td>
                  <td className="px-3 py-2">
                    {item.assigneeName ?? <span className="text-muted">Unassigned</span>}
                  </td>
                  <td className="px-3 py-2">{item.reporterName}</td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    <DateText value={item.dueDate} />
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    <DateText value={item.updatedAt} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {list.pages > 1 && (
        <nav aria-label="Pages" className="mt-4 flex items-center gap-3 text-sm">
          {list.page > 1 && (
            <Link className="text-link" href={address(chosen.sort, chosen.descending, list.page - 1)}>
              Previous page
            </Link>
          )}
          <span>
            Page {list.page} of {list.pages}
          </span>
          {list.page < list.pages && (
            <Link className="text-link" href={address(chosen.sort, chosen.descending, list.page + 1)}>
              Next page
            </Link>
          )}
        </nav>
      )}
    </Page>
  );
}
