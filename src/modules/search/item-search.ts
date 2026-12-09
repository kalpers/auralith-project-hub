import { and, asc, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import type { Database } from "@/db";
import {
  backgroundJobs,
  itemTypes,
  priorities,
  projectComponents,
  projectItemTypeFields,
  projects,
  projectVersions,
  resolutions,
  savedFilters,
  users,
  workflows,
  workflowStatuses,
  workItemLabels,
  workItems,
} from "@/db/schema";
import { withTransaction, type Transaction } from "@/infrastructure/transactions/with-transaction";
import { cardText, type FieldType } from "@/modules/fields/field-rules";
import { historyNames, readFieldValues } from "@/modules/fields/field-values";
import { compileFilter, filterableFields, usesText, type CompiledFilter } from "@/modules/filters/compile";
import { filterContext } from "@/modules/filters/filter-context";
import {
  customFieldDefinition,
  FIELD_DEFINITIONS,
  parseColumns,
  type ColumnId,
  type CustomFieldInfo,
  type StandardField,
} from "@/modules/filters/filter-fields";
import { describePosition, FilterError, parseFilter, type SortTerm } from "@/modules/filters/filter-language";
import { MAX_RESULTS, RESULTS_PER_PAGE } from "@/modules/filters/saved-filter-rules";
import { requireUser, type Actor, type AuthorizedUser } from "@/modules/permissions/authorize";
import { savedFilterToRun } from "@/modules/filters/saved-filters";
import { readableFilter } from "@/modules/permissions/filter-access";
import { itemFilter } from "@/modules/permissions/item-access";
import { projectFilter, requireProjectPermission } from "@/modules/permissions/project-access";
import { readItemReleases } from "@/modules/releases/item-releases";
import { visibleItems } from "@/modules/work-items/hierarchy";
import { formatItemKey } from "@/modules/work-items/item-rules";

import { SEARCH_REINDEX_JOB, searchLanguage } from "./entries";
import { MAX_QUICK_FIND, prefixQuery, QUICK_FIND_LIMIT } from "./search-rules";

const assignee = alias(users, "assignee");
const reporter = alias(users, "reporter");

/** Whether the job that builds search entries after an upgrade is still running (D13). */
export async function searchIndexBuilding(tx: Transaction, organizationId: string): Promise<boolean> {
  const [job] = await tx
    .select({ id: backgroundJobs.id })
    .from(backgroundJobs)
    .where(
      and(
        eq(backgroundJobs.organizationId, organizationId),
        eq(backgroundJobs.kind, SEARCH_REINDEX_JOB),
        inArray(backgroundJobs.status, ["queued", "running"]),
      ),
    )
    .limit(1);
  return Boolean(job);
}

export type FilterProblem = { message: string; start: number; end: number; line: number; column: number };

export function filterProblem(text: string, error: FilterError): FilterProblem {
  return { message: error.message, start: error.start, end: error.end, ...describePosition(text, error.start) };
}

export type ColumnInfo = { id: ColumnId; label: string; sortable: boolean; sortField: string | null };

/** Columns by ID with their labels, leaving out custom fields that are retired or unknown (D16). */
export function columnInfo(columns: readonly ColumnId[], custom: readonly CustomFieldInfo[]): ColumnInfo[] {
  return columns.flatMap((column): ColumnInfo[] => {
    if (column.startsWith("field:")) {
      const field = custom.find((candidate) => candidate.id === column.slice(6));
      if (!field) return [];
      const definition = customFieldDefinition(field.name, field.type);
      if (!definition.column) return [];
      return [{ id: column, label: field.name, sortable: definition.sortable, sortField: field.name }];
    }
    const definition = FIELD_DEFINITIONS[column as StandardField];
    return [{ id: column, label: definition.label, sortable: definition.sortable, sortField: column }];
  });
}

/** The access filter, always outside the compiled condition (`README.md` 6, D6). */
function visibleTo(userId: string): SQL {
  return itemFilter(userId, "project.browse");
}

export type ResultRow = Awaited<ReturnType<typeof readRows>>[number];

async function readRows(tx: Transaction, userId: string, ids: string[], columns: readonly ColumnId[], custom: CustomFieldInfo[]) {
  if (ids.length === 0) return [];
  const rows = await tx
    .select({
      id: workItems.id,
      number: workItems.number,
      projectId: workItems.projectId,
      projectKey: projects.key,
      projectName: projects.name,
      estimateUnit: projects.estimateUnit,
      summary: workItems.summary,
      typeId: workItems.itemTypeId,
      typeName: itemTypes.name,
      typeIcon: itemTypes.icon,
      level: itemTypes.level,
      statusName: workflowStatuses.name,
      statusCategory: workflowStatuses.category,
      resolutionName: resolutions.name,
      priorityName: priorities.name,
      priorityRank: priorities.rank,
      assigneeName: assignee.name,
      reporterName: reporter.name,
      parentId: workItems.parentId,
      sprintName: sql<string | null>`(select s.name from sprints s where s.id = coalesce(${workItems.sprintId}, (select p.sprint_id from work_items p where p.id = ${workItems.parentId})))`,
      epicId: sql<string | null>`(case ${itemTypes.level} when 'standard' then ${workItems.parentId} when 'subtask' then (select pp.parent_id from work_items pp where pp.id = ${workItems.parentId}) end)`,
      restricted: sql<boolean>`exists (select 1 from work_item_restrictions r where r.item_id = case ${itemTypes.level} when 'subtask' then ${workItems.parentId} else ${workItems.id} end)`,
      estimate: workItems.estimate,
      dueDate: workItems.dueDate,
      startDate: workItems.startDate,
      createdAt: workItems.createdAt,
      updatedAt: workItems.updatedAt,
    })
    .from(workItems)
    .innerJoin(projects, eq(projects.id, workItems.projectId))
    .innerJoin(itemTypes, eq(itemTypes.id, workItems.itemTypeId))
    .innerJoin(workflowStatuses, eq(workflowStatuses.id, workItems.statusId))
    .innerJoin(priorities, eq(priorities.id, workItems.priorityId))
    .innerJoin(reporter, eq(reporter.id, workItems.reporterUserId))
    .leftJoin(assignee, eq(assignee.id, workItems.assigneeUserId))
    .leftJoin(resolutions, eq(resolutions.id, workItems.resolutionId))
    .where(inArray(workItems.id, ids));
  const labels = await tx
    .select({ itemId: workItemLabels.itemId, label: workItemLabels.label })
    .from(workItemLabels)
    .where(inArray(workItemLabels.itemId, ids))
    .orderBy(asc(sql`lower(${workItemLabels.label})`));
  // Components and versions by name; a subtask's versions are its parent's (Phase 15 D11, D22).
  const releases = await readItemReleases(
    tx,
    ids,
    new Map(rows.flatMap((row) => (row.level === "subtask" && row.parentId ? [[row.id, row.parentId] as const] : []))),
  );
  // A parent or epic shows only when the reader can view it (Phase 9 C3).
  const shown = await visibleItems(
    tx,
    userId,
    rows.flatMap((row) => [row.parentId, row.epicId].filter((value): value is string => value !== null)),
  );

  // Custom fields, only where the item's type uses them in its project (7.5).
  const fieldIds = columns.filter((column) => column.startsWith("field:")).map((column) => column.slice(6));
  const fields = new Map(custom.filter((field) => fieldIds.includes(field.id)).map((field) => [field.id, field]));
  const values = await readFieldValues(tx, ids, [...fields.keys()]);
  const active =
    fields.size === 0
      ? []
      : await tx
          .select({
            projectId: projectItemTypeFields.projectId,
            typeId: projectItemTypeFields.itemTypeId,
            fieldId: projectItemTypeFields.fieldId,
          })
          .from(projectItemTypeFields)
          .where(inArray(projectItemTypeFields.fieldId, [...fields.keys()]));
  const activeSet = new Set(active.map((row) => `${row.projectId}:${row.typeId}:${row.fieldId}`));
  const valueIds = [...values.values()].flatMap((record) =>
    Object.values(record).flatMap((value) => (Array.isArray(value) ? value : typeof value === "string" ? [value] : [])),
  );
  const names = fields.size === 0 ? { options: {}, people: {} } : await historyNames(tx, [], valueIds);

  const byId = new Map(rows.map((row) => [row.id, row]));
  return ids.flatMap((id) => {
    const row = byId.get(id);
    if (!row) return [];
    const custom: Record<string, string | null> = {};
    for (const [fieldId, field] of fields) {
      const value = activeSet.has(`${row.projectId}:${row.typeId}:${fieldId}`) ? (values.get(id)?.[fieldId] ?? null) : null;
      custom[fieldId] = value === null ? null : cardText(field.type as FieldType, value, names);
    }
    // A hidden parent's or epic's ID isn't passed on (C3): only keys the reader can view.
    const shownRow = Object.fromEntries(
      Object.entries(row).filter(([name]) => !["parentId", "epicId", "projectId", "typeId"].includes(name)),
    ) as Omit<typeof row, "parentId" | "epicId" | "projectId" | "typeId">;
    return [
      {
        ...shownRow,
        key: formatItemKey(row.projectKey, row.number),
        labels: labels.filter((label) => label.itemId === id).map((label) => label.label),
        components: (releases.get(id)?.components ?? []).map((entry) => entry.name),
        fixVersions: (releases.get(id)?.fixVersions ?? []).map((entry) => entry.name),
        affectsVersions: (releases.get(id)?.affectsVersions ?? []).map((entry) => entry.name),
        parentKey: row.parentId && row.parentId !== row.epicId ? (shown.get(row.parentId)?.key ?? null) : null,
        epicKey: row.epicId ? (shown.get(row.epicId)?.key ?? null) : null,
        custom,
      },
    ];
  });
}

export type SearchInput = {
  /** The filter text the reader is looking at. Left out with `filterId`, the saved filter's own. */
  text?: string;
  /** A saved filter the reader may open, run under their own access (D21). */
  filterId?: string;
  /** For someone else's saved filter: names the reader can't see match nothing (C4). */
  lenient?: boolean;
  columns?: readonly string[] | string | null;
  page?: number;
  /** The project Items screen: this project only, which the reader must be able to browse (D15). */
  projectKey?: string;
  /** A bulk edit's changed items, from its notice (C5). */
  bulkJobId?: string;
};

export type SearchResult =
  | {
      outcome: "error";
      problem: FilterProblem;
      columns: ColumnInfo[];
      indexBuilding: boolean;
    }
  | {
      outcome: "ok";
      total: number;
      /** More than 10,000 matched; the total is shown as "10,000+" (D17). */
      capped: boolean;
      page: number;
      pages: number;
      rows: ResultRow[];
      columns: ColumnInfo[];
      sort: SortTerm[];
      hiddenReferences: boolean;
      indexBuilding: boolean;
    };

/**
 * Items matching a filter that the reader can view (8.1 to 8.3, 8.5), 50 a page. Counts, sort and
 * paging use only viewable items (C3, D17). A filter with a mistake returns where it is (D7).
 */
export async function searchItems(database: Database, actor: Actor | null, input: SearchInput): Promise<SearchResult> {
  return withTransaction(database, async (tx) => {
    const user = await requireUser(tx, actor);
    const project = input.projectKey
      ? (await requireProjectPermission(tx, actor, { key: input.projectKey }, "project.browse")).project
      : null;
    const saved = input.filterId ? await savedFilterToRun(tx, user, input.filterId) : null;
    const text = input.text ?? saved?.query ?? "";
    // Someone else's filter, unedited, runs leniently (C4).
    const lenient = input.lenient ?? (saved !== null && input.text === undefined && saved.lenient);
    const custom = await filterableFields(tx, user.organizationId);
    const columns = columnInfo(parseColumns(input.columns ?? saved?.columns), custom);
    const indexBuilding = await searchIndexBuilding(tx, user.organizationId);
    let compiled: CompiledFilter;
    try {
      compiled = await compileFilter(await filterContext(tx, user, lenient), text, custom);
    } catch (error) {
      if (!(error instanceof FilterError)) throw error;
      return { outcome: "error", problem: filterProblem(text, error), columns, indexBuilding };
    }
    const where = and(
      eq(workItems.organizationId, user.organizationId),
      visibleTo(user.id),
      project ? eq(workItems.projectId, project.id) : undefined,
      input.bulkJobId
        ? sql`${workItems.id} in (select b.item_id from bulk_edit_items b where b.job_id = ${input.bulkJobId} and b.outcome = 'changed')`
        : undefined,
      sql`(${compiled.where})`,
    );
    const [{ total }] = await tx.execute<{ total: number }>(
      sql`select count(*)::int as total from (select 1 from work_items where ${where} limit ${MAX_RESULTS + 1}) matched`,
    );
    const capped = total > MAX_RESULTS;
    const shownTotal = Math.min(total, MAX_RESULTS);
    const pages = Math.max(1, Math.ceil(shownTotal / RESULTS_PER_PAGE));
    const page = Math.min(Math.max(1, Math.trunc(input.page ?? 1) || 1), pages);
    const ids = (
      await tx
        .select({ id: workItems.id })
        .from(workItems)
        .where(where)
        .orderBy(...compiled.orderBy)
        .limit(RESULTS_PER_PAGE)
        .offset((page - 1) * RESULTS_PER_PAGE)
    ).map((row) => row.id);
    const parsed = parseFilter(text);
    return {
      outcome: "ok",
      total: shownTotal,
      capped,
      page,
      pages,
      rows: await readRows(tx, user.id, ids, columns.map((column) => column.id), custom),
      columns,
      sort: parsed.orderBy,
      hiddenReferences: compiled.hiddenReferences,
      indexBuilding: indexBuilding && usesText(compiled.checked),
    };
  });
}

export const EXPORT_MAX_ROWS = 5000;
const EXPORT_BATCH = 500;

export type ExportRows =
  | { outcome: "error"; problem: FilterProblem }
  | { outcome: "too-many"; limit: number }
  | { outcome: "ok"; columns: ColumnInfo[]; rows: ResultRow[]; projectKey: string | null; projectId: string | null };

/**
 * Every item the reader can view that a filter matches, in the filter's order, up to 5,000, for a
 * CSV export (17.1, Phase 19 D3, D4). The same filter text, access filter and columns as the list.
 * More than the limit is refused with no count, so nothing says how many items exist (C1). Rows
 * are read in batches of 500 in one transaction, so the file is one consistent view.
 */
export async function searchForExport(database: Database, actor: Actor | null, input: SearchInput): Promise<ExportRows> {
  return withTransaction(database, async (tx) => {
    const user = await requireUser(tx, actor);
    const project = input.projectKey
      ? (await requireProjectPermission(tx, actor, { key: input.projectKey }, "project.browse")).project
      : null;
    const saved = input.filterId ? await savedFilterToRun(tx, user, input.filterId) : null;
    const text = input.text ?? saved?.query ?? "";
    const lenient = input.lenient ?? (saved !== null && input.text === undefined && saved.lenient);
    const custom = await filterableFields(tx, user.organizationId);
    const columns = columnInfo(parseColumns(input.columns ?? saved?.columns), custom);
    let compiled: CompiledFilter;
    try {
      compiled = await compileFilter(await filterContext(tx, user, lenient), text, custom);
    } catch (error) {
      if (!(error instanceof FilterError)) throw error;
      return { outcome: "error", problem: filterProblem(text, error) };
    }
    const ids = (
      await tx
        .select({ id: workItems.id })
        .from(workItems)
        .where(
          and(
            eq(workItems.organizationId, user.organizationId),
            visibleTo(user.id),
            project ? eq(workItems.projectId, project.id) : undefined,
            sql`(${compiled.where})`,
          ),
        )
        .orderBy(...compiled.orderBy)
        .limit(EXPORT_MAX_ROWS + 1)
    ).map((row) => row.id);
    if (ids.length > EXPORT_MAX_ROWS) return { outcome: "too-many", limit: EXPORT_MAX_ROWS };
    const rows: ResultRow[] = [];
    const columnIds = columns.map((column) => column.id);
    for (let at = 0; at < ids.length; at += EXPORT_BATCH) {
      rows.push(...(await readRows(tx, user.id, ids.slice(at, at + EXPORT_BATCH), columnIds, custom)));
    }
    return { outcome: "ok", columns, rows, projectKey: project?.key ?? null, projectId: project?.id ?? null };
  });
}

/**
 * The IDs of up to `limit` items matching a filter that the reader can view, in the filter's order,
 * for a bulk edit's selection (D25). Throws `FilterError` for a mistake.
 */
export async function matchingItemIds(
  tx: Transaction,
  user: Pick<AuthorizedUser, "id" | "organizationId">,
  text: string,
  limit: number,
  options: { lenient?: boolean; projectId?: string } = {},
): Promise<string[]> {
  const compiled = await compileFilter(await filterContext(tx, user, options.lenient ?? false), text);
  const rows = await tx
    .select({ id: workItems.id })
    .from(workItems)
    .where(
      and(
        eq(workItems.organizationId, user.organizationId),
        visibleTo(user.id),
        options.projectId ? eq(workItems.projectId, options.projectId) : undefined,
        sql`(${compiled.where})`,
      ),
    )
    .orderBy(...compiled.orderBy)
    .limit(limit);
  return rows.map((row) => row.id);
}

/**
 * Quick find (8.7, D24): an exact key the reader can view, up to five items by summary words, five
 * projects (with their boards) and five saved filters the reader owns or that are shared with them.
 * A hidden item's key finds nothing, as a missing one (C3).
 */
export async function quickFind(database: Database, actor: Actor | null, text: string) {
  return withTransaction(database, async (tx) => {
    const user = await requireUser(tx, actor);
    const query = [...text.trim()].slice(0, MAX_QUICK_FIND).join("");
    const empty = { exact: null, items: [], projects: [], filters: [] };
    if (query === "") return empty;
    const language = await searchLanguage(tx, user.organizationId);
    const keyMatch = /^([A-Za-z]{2,10})-([1-9]\d{0,8})$/.exec(query);
    const visible = visibleTo(user.id);

    let exact: { key: string; summary: string } | null = null;
    if (keyMatch) {
      const [row] = await tx
        .select({ number: workItems.number, summary: workItems.summary, key: projects.key })
        .from(workItems)
        .innerJoin(projects, eq(projects.id, workItems.projectId))
        .where(
          and(
            eq(projects.organizationId, user.organizationId),
            eq(projects.key, keyMatch[1].toUpperCase()),
            eq(workItems.number, Number(keyMatch[2])),
            visible,
          ),
        );
      if (row) exact = { key: formatItemKey(row.key, row.number), summary: row.summary };
    }

    const prefix = prefixQuery(query);
    const items = prefix
      ? await tx
          .select({ id: workItems.id, number: workItems.number, summary: workItems.summary, key: projects.key })
          .from(workItems)
          .innerJoin(projects, eq(projects.id, workItems.projectId))
          .where(
            and(
              eq(workItems.organizationId, user.organizationId),
              sql`${workItems.id} in (select e.item_id from item_search_entries e where e.comment_id is null and e.organization_id = ${user.organizationId} and e.vector @@ to_tsquery(${language}::regconfig, ${prefix}))`,
              visible,
            ),
          )
          .orderBy(sql`${workItems.updatedAt} desc`, asc(workItems.id))
          .limit(QUICK_FIND_LIMIT)
      : [];
    const lower = query.toLowerCase();
    const pattern = `%${lower.replace(/[\\%_]/g, "\\$&")}%`;
    const projectRows = await tx
      .select({ key: projects.key, name: projects.name, template: projects.template })
      .from(projects)
      .where(
        and(
          eq(projects.organizationId, user.organizationId),
          sql`(lower(${projects.name}) like ${pattern} or lower(${projects.key}) like ${pattern})`,
          projectFilter(user.id, "project.browse"),
          isNull(projects.archivedAt),
        ),
      )
      .orderBy(asc(sql`lower(${projects.name})`))
      .limit(QUICK_FIND_LIMIT);
    const filterRows = await tx
      .select({ id: savedFilters.id, name: savedFilters.name })
      .from(savedFilters)
      .where(
        and(
          eq(savedFilters.organizationId, user.organizationId),
          sql`lower(${savedFilters.name}) like ${pattern}`,
          readableFilter(user.id),
        ),
      )
      .orderBy(asc(sql`lower(${savedFilters.name})`), asc(savedFilters.id))
      .limit(QUICK_FIND_LIMIT);
    return {
      exact,
      items: items
        .map((row) => ({ key: formatItemKey(row.key, row.number), summary: row.summary }))
        .filter((item) => item.key !== exact?.key),
      projects: projectRows.map((row) => ({ key: row.key, name: row.name, board: row.template !== "basic" })),
      filters: filterRows,
    };
  });
}

/**
 * What the builder's pickers offer (D19): only names the reader can see. Projects they can browse,
 * statuses of those projects' workflows, and the organization's types, priorities, resolutions and
 * custom fields, which everyone sees.
 */
export async function filterOptions(database: Database, actor: Actor | null) {
  return withTransaction(database, async (tx) => {
    const user = await requireUser(tx, actor);
    const projectRows = await tx
      .select({ key: projects.key, name: projects.name })
      .from(projects)
      .where(
        and(
          eq(projects.organizationId, user.organizationId),
          projectFilter(user.id, "project.browse"),
          isNull(projects.archivedAt),
        ),
      )
      .orderBy(asc(projects.key));
    const statusRows = await tx
      .selectDistinct({ name: workflowStatuses.name })
      .from(workflowStatuses)
      .innerJoin(workflows, eq(workflows.id, workflowStatuses.workflowId))
      .innerJoin(projects, eq(projects.id, workflows.projectId))
      .where(
        and(
          eq(projects.organizationId, user.organizationId),
          sql`${workflowStatuses.removedAt} is null`,
          projectFilter(user.id, "project.browse"),
        ),
      )
      .orderBy(asc(workflowStatuses.name));
    const named = async (table: typeof itemTypes | typeof priorities | typeof resolutions) =>
      (
        await tx
          .select({ name: table.name })
          .from(table)
          .where(eq(table.organizationId, user.organizationId))
          .orderBy(asc(table.name))
      ).map((row) => row.name);
    // Components and versions of projects the reader can browse, archived versions last (Phase 15 D23).
    const browsable = and(isNull(projectComponents.deletedAt), projectFilter(user.id, "project.browse"));
    const componentRows = await tx
      .selectDistinct({ name: projectComponents.name })
      .from(projectComponents)
      .innerJoin(projects, eq(projects.id, projectComponents.projectId))
      .where(and(eq(projects.organizationId, user.organizationId), browsable))
      .orderBy(asc(projectComponents.name));
    const versionRows = await tx
      .select({ name: projectVersions.name, archived: sql<boolean>`bool_and(${projectVersions.state} = 'archived')` })
      .from(projectVersions)
      .innerJoin(projects, eq(projects.id, projectVersions.projectId))
      .where(
        and(
          eq(projects.organizationId, user.organizationId),
          isNull(projectVersions.deletedAt),
          projectFilter(user.id, "project.browse"),
        ),
      )
      .groupBy(projectVersions.name)
      .orderBy(sql`bool_and(${projectVersions.state} = 'archived')`, asc(projectVersions.name));
    return {
      projects: projectRows,
      components: componentRows.map((row) => row.name),
      versions: versionRows.map((row) => row.name),
      statuses: statusRows.map((row) => row.name),
      types: await named(itemTypes),
      priorities: await named(priorities),
      resolutions: await named(resolutions),
      customFields: (await filterableFields(tx, user.organizationId)).map(({ id, name, type }) => ({ id, name, type })),
    };
  });
}
