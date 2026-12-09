import { Download, ExternalLink, X } from "lucide-react";
import Link from "next/link";
import { Fragment } from "react";

import { copyFilterAction, saveFilterAction, updateFilterAction } from "@/app/search/actions";
import { ActionForm } from "@/components/action-form";
import { buttonClass } from "@/components/button-kinds";
import { DateText } from "@/components/dates";
import { Empty, Field, LinkButton, Notice } from "@/components/fields";
import { PriorityLabel, TypeIcon } from "@/components/item-icons";
import { RichText } from "@/components/rich-text";
import { StatusLozenge } from "@/components/status-lozenge";
import type { loadSearchPage } from "@/http/page-data";
import { customFieldDefinition, FIELD_DEFINITIONS, STANDARD_FIELDS, type StandardField } from "@/modules/filters/filter-fields";
import { formatFilter, parseFilter, withOrderBy, type FilterNode } from "@/modules/filters/filter-language";
import type { RichText as Document } from "@/modules/work-items/content";

import { ColumnsMenu } from "./columns-menu";
import { FilterEditor } from "./filter-editor";
import { RefreshButton } from "./refresh-button";
import { ResultsList, type ListColumn } from "./results-list";

type Loaded = Awaited<ReturnType<typeof loadSearchPage>>;

/** What the address says (D14): the filter, the saved filter it came from, columns, page, panel. */
export type SearchAddress = {
  q: string | null;
  filter: string | null;
  columns: string | null;
  page: number;
  open: string;
  bulk: string | null;
};

function href(path: string, address: Partial<SearchAddress>): string {
  const params = new URLSearchParams();
  if (address.q !== null && address.q !== undefined) params.set("q", address.q);
  if (address.filter) params.set("filter", address.filter);
  if (address.columns) params.set("columns", address.columns);
  if (address.bulk) params.set("bulk", address.bulk);
  if (address.page && address.page > 1) params.set("page", String(address.page));
  if (address.open) params.set("open", address.open);
  const query = params.toString();
  return query ? `${path}?${query}` : path;
}

/** Fields offered as columns (D16): standard ones that fit a cell, and custom fields except long text. */
function offeredColumns(customFields: Loaded["options"]["customFields"]) {
  return [
    ...STANDARD_FIELDS.filter((name) => FIELD_DEFINITIONS[name].column).map((name) => ({
      id: name as string,
      label: FIELD_DEFINITIONS[name as StandardField].label,
    })),
    ...customFields
      .filter((field) => customFieldDefinition(field.name, field.type).column)
      .map((field) => ({ id: `field:${field.id}`, label: field.name })),
  ];
}

/**
 * The list of items matching a filter (8.1 to 8.6, D14 to D19), shared by `/search` and a project's
 * Items screen. Everything shown is limited to what the reader can view.
 */
export function SearchScreen({
  path,
  address,
  data,
  live,
  projectKey,
}: {
  path: string;
  /** The project Items screen: every result is in this project (D15). */
  projectKey?: string;
  address: SearchAddress;
  data: Loaded;
  /** The project Items screen updates live; `/search` has a Refresh button instead (D15). */
  live: boolean;
}) {
  const { result, filter, panel, options } = data;
  // Someone else's filter that names something hidden: its text isn't shown or edited (C4).
  const textHidden = filter !== null && filter.query === null && address.q === null;
  const text = address.q ?? filter?.query ?? "";
  const columnIds = result.columns.map((column) => column.id);
  const keep: Partial<SearchAddress> = {
    q: address.q,
    filter: address.filter,
    columns: address.columns,
    bulk: address.bulk,
  };
  const baseHref = href(path, { ...keep, page: result.outcome === "ok" ? result.page : 1 });
  const sorted = result.outcome === "ok" ? result.sort[0] : undefined;
  const columns: ListColumn[] = result.columns.map((column) => {
    const current =
      sorted && column.sortField && sorted.field.name.toLowerCase() === column.sortField.toLowerCase() ? sorted : null;
    const custom = column.id.startsWith("field:");
    return {
      id: column.id,
      label: column.label,
      sorted: current ? (current.descending ? "descending" : "ascending") : null,
      href:
        column.sortable && column.sortField && !textHidden
          ? href(path, {
              ...keep,
              q: withOrderBy(text, [
                { field: { name: column.sortField, quoted: custom, start: 0, end: 0 }, descending: current ? !current.descending : false },
              ]),
            })
          : null,
    };
  });
  const bulkAllHref =
    filter && address.q === null
      ? `/bulk/new?filter=${filter.id}`
      : `/bulk/new?q=${encodeURIComponent(projectKey ? inProject(text, projectKey) : text)}`;

  return (
    <div className={panel ? "lg:grid lg:grid-cols-[minmax(0,1fr)_24rem] lg:gap-6" : ""}>
      <div className="min-w-0">
        {filter && (
          <p className="mb-2 text-sm text-muted">
            Saved filter <span className="font-semibold text-fg">{filter.name}</span>
            {!filter.mine && <> by {filter.ownerName}</>}.{" "}
            <Link href={`/filters/${filter.id}`} className="text-link">
              Details and sharing
            </Link>
          </p>
        )}
        {textHidden ? (
          <Notice kind="info">This filter refers to projects or items you can&apos;t view. It shows only what you can view.</Notice>
        ) : (
          <FilterEditor
            // A new address (a sort header, a page) starts from its own text, not what was typed before.
            key={text}
            action={path}
            text={text}
            problem={result.outcome === "error" ? result.problem : null}
            options={options}
            hidden={{ filter: address.filter ?? "", columns: address.columns ?? "", bulk: address.bulk ?? "" }}
          />
        )}
        {address.bulk && <Notice kind="info">Showing the items changed in a bulk edit that you can view.</Notice>}
        {result.indexBuilding && (
          <Notice kind="warning">The search index is being built. Searches for words may miss some items until it finishes.</Notice>
        )}
        {result.outcome === "ok" && result.hiddenReferences && !textHidden && (
          <Notice kind="info">This filter refers to projects or items you can&apos;t view. They match nothing.</Notice>
        )}
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-muted" aria-live="polite">
            {result.outcome === "ok"
              ? result.capped
                ? "10,000+ items"
                : result.total === 1
                  ? "1 item"
                  : `${result.total} items`
              : "Fix the filter to see items."}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {!live && <RefreshButton />}
            {result.outcome === "ok" && result.rows.length > 0 && (
              <a href={exportHref(address, columnIds, projectKey)} download className={buttonClass("secondary")}>
                <Download aria-hidden size={16} />
                Export CSV
              </a>
            )}
            <ColumnsMenu key={columnIds.join(",")} offered={offeredColumns(options.customFields)} chosen={columnIds} hrefFor={href(path, { ...keep, columns: null })} />
          </div>
        </div>
        {result.outcome === "ok" &&
          (result.rows.length === 0 ? (
            <Empty>No items match this filter.</Empty>
          ) : (
            <ResultsList
              // The choice of items is per page (D25).
              key={baseHref}
              columns={columns}
              rows={result.rows}
              baseHref={baseHref}
              openKey={panel && panel !== "hidden" ? panel.key : address.open || null}
              total={result.total}
              bulkAllHref={bulkAllHref}
            />
          ))}
        {result.outcome === "ok" && result.pages > 1 && (
          <nav aria-label="Pages" className="mt-4 flex flex-wrap items-center gap-2 text-sm">
            {result.page > 1 && (
              <Link className="text-link inline-flex min-h-6 items-center" href={href(path, { ...keep, page: result.page - 1 })}>
                Previous page
              </Link>
            )}
            {pageNumbers(result.page, result.pages).map((number, index) =>
              number === null ? (
                <span key={`gap-${index}`} aria-hidden>
                  …
                </span>
              ) : number === result.page ? (
                <span key={number} aria-current="page" className="rounded bg-accent-soft px-2 py-0.5 font-semibold text-accent">
                  {number}
                </span>
              ) : (
                <Link key={number} className="text-link inline-flex min-h-6 min-w-6 items-center justify-center px-1" href={href(path, { ...keep, page: number })}>
                  <span className="sr-only">Page </span>
                  {number}
                </Link>
              ),
            )}
            {result.page < result.pages && (
              <Link className="text-link inline-flex min-h-6 items-center" href={href(path, { ...keep, page: result.page + 1 })}>
                Next page
              </Link>
            )}
          </nav>
        )}
        {result.outcome === "ok" && !textHidden && (
          <SaveFilter filter={filter} text={text} columns={columnIds.join(",")} />
        )}
        {filter && !filter.mine && filter.query !== null && (
          <details className="mt-4">
            <summary className="cursor-pointer text-sm font-medium">Save a copy as my own</summary>
            <ActionForm action={copyFilterAction} submit="Save copy">
              <input type="hidden" name="filterId" value={filter.id} />
              <Field label="Name" name="name" maxLength={100} defaultValue={`${filter.name} (copy)`} />
            </ActionForm>
          </details>
        )}
      </div>
      {panel && <ItemPanel panel={panel} closeHref={baseHref} />}
    </div>
  );
}

/** The CSV export of this list: the filter text or saved filter and the columns shown (Phase 19 D1). */
function exportHref(address: SearchAddress, columns: readonly string[], projectKey: string | undefined): string {
  const params = new URLSearchParams();
  if (projectKey) params.set("project", projectKey);
  if (address.q !== null) params.set("q", address.q);
  if (address.filter) params.set("filter", address.filter);
  params.set("columns", columns.join(","));
  return `/api/export?${params.toString()}`;
}

/** The filter limited to one project, for a bulk edit of every result on its Items screen. */
function inProject(text: string, key: string): string {
  let parsed;
  try {
    parsed = parseFilter(text);
  } catch {
    return text;
  }
  const project: FilterNode = {
    kind: "condition",
    field: { name: "project", quoted: false, start: 0, end: 0 },
    operator: "=",
    values: [{ text: key, quoted: false, start: 0, end: 0 }],
    start: 0,
    end: 0,
  };
  return formatFilter({ where: parsed.where ? { kind: "and", items: [project, parsed.where] } : project, orderBy: parsed.orderBy });
}

/** Pages to link: the first, the last, and two each side of the current one. */
function pageNumbers(page: number, pages: number): (number | null)[] {
  const shown = new Set([1, pages, page - 2, page - 1, page, page + 1, page + 2].filter((n) => n >= 1 && n <= pages));
  const sorted = [...shown].sort((a, b) => a - b);
  return sorted.flatMap((number, index) => (index > 0 && number - sorted[index - 1] > 1 ? [null, number] : [number]));
}

function SaveFilter({ filter, text, columns }: { filter: Loaded["filter"]; text: string; columns: string }) {
  if (filter?.mine) {
    return (
      <details className="mt-6">
        <summary className="cursor-pointer text-sm font-medium">Save this filter</summary>
        <ActionForm action={updateFilterAction} submit="Save changes">
          <input type="hidden" name="filterId" value={filter.id} />
          <input type="hidden" name="version" value={filter.version} />
          <input type="hidden" name="query" value={text} />
          <input type="hidden" name="columns" value={columns} />
          <Field label="Name" name="name" maxLength={100} defaultValue={filter.name} />
        </ActionForm>
        <ActionForm action={saveFilterAction} submit="Save as a new filter">
          <input type="hidden" name="query" value={text} />
          <input type="hidden" name="columns" value={columns} />
          <Field label="New filter's name" name="name" maxLength={100} />
        </ActionForm>
      </details>
    );
  }
  return (
    <details className="mt-6">
      <summary className="cursor-pointer text-sm font-medium">Save this filter</summary>
      <ActionForm action={saveFilterAction} submit="Save filter">
        <input type="hidden" name="query" value={text} />
        <input type="hidden" name="columns" value={columns} />
        <Field label="Name" name="name" maxLength={100} hint="Only you see it until you share it." />
      </ActionForm>
    </details>
  );
}

/** The chosen item beside the list, read only (D18). Hidden and missing look the same (C3). */
function ItemPanel({ panel, closeHref }: { panel: NonNullable<Loaded["panel"]>; closeHref: string }) {
  return (
    <aside
      aria-label={panel === "hidden" ? "Item" : `Item ${panel.key}`}
      className="fixed inset-0 z-40 overflow-y-auto bg-canvas p-4 lg:sticky lg:top-20 lg:z-auto lg:max-h-[calc(100vh-6rem)] lg:rounded-lg lg:border lg:border-line lg:p-4"
    >
      <div className="mb-3 flex items-center justify-between gap-2">
        {panel === "hidden" ? (
          <h2 className="text-lg font-semibold">Item</h2>
        ) : (
          <h2 className="min-w-0 text-lg font-semibold break-words">
            <span className="mr-2 text-muted">{panel.key}</span>
            {panel.summary}
          </h2>
        )}
        <Link href={closeHref} scroll={false} className="inline-flex min-h-9 min-w-9 items-center justify-center rounded-md hover:bg-hover">
          <X aria-hidden size={18} />
          <span className="sr-only">Close</span>
        </Link>
      </div>
      {panel === "hidden" ? (
        <p className="text-sm">Not found or no access.</p>
      ) : (
        <>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
            <dt className="text-muted">Status</dt>
            <dd>
              <StatusLozenge name={panel.status.name} category={panel.status.category} />
            </dd>
            <dt className="text-muted">Type</dt>
            <dd>
              <TypeIcon icon={panel.type.icon} name={panel.type.name} /> {panel.type.name}
            </dd>
            <dt className="text-muted">Priority</dt>
            <dd>
              <PriorityLabel rank={panel.priority.rank} name={panel.priority.name} />
            </dd>
            <dt className="text-muted">Assignee</dt>
            <dd>{panel.assignee?.name ?? <span className="text-muted">Unassigned</span>}</dd>
            <dt className="text-muted">Reporter</dt>
            <dd>{panel.reporter.name}</dd>
            <dt className="text-muted">Due</dt>
            <dd>{panel.dueDate ? <DateText value={panel.dueDate} /> : <span className="text-muted">None</span>}</dd>
            {(
              [
                ["Components", panel.releases.components],
                ["Fix versions", panel.releases.fixVersions],
                ["Affects versions", panel.releases.affectsVersions],
              ] as const
            ).map(([label, list]) => (
              <Fragment key={label}>
                <dt className="text-muted">{label}</dt>
                <dd>
                  {list.length === 0 ? (
                    <span className="text-muted">None</span>
                  ) : (
                    list.map((entry) => entry.name).join(", ")
                  )}
                </dd>
              </Fragment>
            ))}
          </dl>
          <h3 className="mt-4 mb-1 text-sm font-semibold">Description</h3>
          {panel.description ? (
            <RichText doc={panel.description as Document} names={panel.mentionNames} label="Description" />
          ) : (
            <p className="text-sm text-muted">None</p>
          )}
          <LinkButton href={`/items/${panel.key}`} className="mt-4">
            <ExternalLink aria-hidden size={16} />
            Open item
          </LinkButton>
        </>
      )}
    </aside>
  );
}
