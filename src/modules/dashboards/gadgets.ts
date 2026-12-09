import { and, asc, desc, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";

import type { Database } from "@/db";
import {
  customFields,
  itemTypes,
  priorities,
  projects,
  savedFilters,
  sprints,
  users,
  workflowStatuses,
  workItems,
} from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import { withTransaction, type Transaction } from "@/infrastructure/transactions/with-transaction";
import { compileFilter, filterableFields } from "@/modules/filters/compile";
import { filterContext } from "@/modules/filters/filter-context";
import { FIELD_DEFINITIONS, STANDARD_FIELDS } from "@/modules/filters/filter-fields";
import { FilterError, quote, withOrderBy } from "@/modules/filters/filter-language";
import { fieldName } from "@/modules/notifications/notification-rules";
import { requireUser, type Actor, type AuthorizedUser } from "@/modules/permissions/authorize";
import { readableFilter } from "@/modules/permissions/filter-access";
import { itemFilter } from "@/modules/permissions/item-access";
import { projectFilter } from "@/modules/permissions/project-access";
import { addDays, CATEGORY_LABELS, foldSlices, localDay, type Slice, type StatusCategory } from "@/modules/reports/report-rules";
import { createdResolvedOf, organizationTimeZone, sprintBurndown } from "@/modules/reports/reports";
import { searchItems, type ColumnInfo, type ResultRow } from "@/modules/search/item-search";
import { formatItemKey, type HistoryField } from "@/modules/work-items/item-rules";

import {
  ACTIVITY_FIRST,
  ACTIVITY_MAX,
  ASSIGNED_ROWS,
  COUNT_FIELD_LABELS,
  COUNT_FIELDS,
  GADGET_LABELS,
  MAX_BARS,
  MAX_PIE_SLICES,
  parseGadget,
  type AnyGadget,
  type CountField,
  type GadgetSettings,
  type GadgetSource,
  type GadgetType,
} from "./dashboard-rules";
import { getDashboard } from "./dashboards";

/**
 * What each gadget shows (14.3, 14.4, Phase 16 D17 to D24): always worked out for the viewer, under
 * their own access, with `me` meaning them. A gadget whose filter or project the viewer can't see
 * says so and shows nothing else, not even the name (D17). Each runs on its own, so one that fails
 * never stops the rest.
 */

export const HIDDEN_FILTER = "This gadget uses a filter that isn't shared with you.";
export const HIDDEN_PROJECT = "This gadget uses a project you can't view.";
export const BROKEN_FILTER = "This gadget's filter can't run now. Its owner can check it.";

type Resolved = {
  /** Items the source holds that the viewer can view, as a condition on `work_items`. */
  condition: SQL;
  projectIds: string[] | null;
  name: string;
  /** "Open in search" for the whole source. */
  href: string;
  /** The source as filter text, when the viewer may see it, for links to a part of it. */
  text: string | null;
};
type Refusal = { refusal: string };

async function resolveSource(tx: Transaction, viewer: AuthorizedUser, source: GadgetSource): Promise<Resolved | Refusal> {
  if (source.kind === "project") {
    const [project] = await tx
      .select({ id: projects.id, key: projects.key, name: projects.name })
      .from(projects)
      .where(
        and(
          eq(projects.id, source.projectId),
          eq(projects.organizationId, viewer.organizationId),
          projectFilter(viewer.id, "project.browse"),
        ),
      );
    if (!project) return { refusal: HIDDEN_PROJECT };
    const text = `project = ${project.key}`;
    return {
      condition: and(eq(workItems.projectId, project.id), itemFilter(viewer.id, "project.browse", project.id))!,
      projectIds: [project.id],
      name: project.name,
      href: `/projects/${project.key}/items`,
      text,
    };
  }
  const [filter] = await tx
    .select()
    .from(savedFilters)
    .where(
      and(eq(savedFilters.id, source.filterId), eq(savedFilters.organizationId, viewer.organizationId), readableFilter(viewer.id)),
    );
  if (!filter) return { refusal: HIDDEN_FILTER };
  const mine = filter.ownerUserId === viewer.id;
  try {
    const compiled = await compileFilter(await filterContext(tx, viewer, !mine), filter.query);
    return {
      condition: and(
        eq(workItems.organizationId, viewer.organizationId),
        itemFilter(viewer.id, "project.browse"),
        sql`(${compiled.where})`,
      )!,
      projectIds: null,
      name: filter.name,
      href: `/search?filter=${filter.id}`,
      // Someone else's text only when it names nothing hidden from the viewer (Phase 14 C4).
      text: mine || !compiled.hiddenReferences ? withOrderBy(filter.query, []) : null,
    };
  } catch (error) {
    if (error instanceof FilterError) return { refusal: BROKEN_FILTER };
    throw error;
  }
}

const searchHref = (text: string) => `/search?q=${encodeURIComponent(text)}`;
const within = (base: string | null, condition: string) =>
  base === null ? null : searchHref(base.trim() === "" ? condition : `(${base}) and ${condition}`);

// ---------------------------------------------------------------------------------------------

export type CountSlice = Slice & { href: string | null };

/** The value expressions and filter conditions for counting by a field (D20). */
async function countRows(tx: Transaction, condition: SQL, field: CountField) {
  const where = sql`w.id in (select ${workItems.id} from work_items where ${condition})`;
  type Row = { key: string | null; label: string | null; text: string | null; count: number };
  const run = (query: SQL) => tx.execute<Row>(query);
  switch (field) {
    case "project":
      return run(sql`select p.id::text as key, p.name as label, p.key as text, count(*)::int as count
        from work_items w join projects p on p.id = w.project_id where ${where} group by p.id, p.name, p.key`);
    case "type":
      return run(sql`select t.id::text as key, t.name as label, t.name as text, count(*)::int as count
        from work_items w join item_types t on t.id = w.item_type_id where ${where} group by t.id, t.name`);
    case "status":
      return run(sql`select lower(s.name) as key, min(s.name) as label, min(s.name) as text, count(*)::int as count
        from work_items w join workflow_statuses s on s.id = w.status_id where ${where} group by lower(s.name)`);
    case "status category":
      return run(sql`select s.category as key, s.category as label, s.category as text, count(*)::int as count
        from work_items w join workflow_statuses s on s.id = w.status_id where ${where} group by s.category`);
    case "priority":
      return run(sql`select p.id::text as key, p.name as label, p.name as text, count(*)::int as count
        from work_items w join priorities p on p.id = w.priority_id where ${where} group by p.id, p.name`);
    case "assignee":
    case "reporter": {
      const column = sql.raw(field === "assignee" ? "w.assignee_user_id" : "w.reporter_user_id");
      return run(sql`select u.id::text as key, u.name as label, coalesce(u.email, u.name) as text, count(*)::int as count
        from work_items w left join users u on u.id = ${column} where ${where} group by u.id, u.name, u.email`);
    }
    case "labels":
      return run(sql`select lower(l.label) as key, min(l.label) as label, min(l.label) as text, count(*)::int as count
        from work_items w left join work_item_labels l on l.item_id = w.id where ${where} group by lower(l.label)`);
    case "components":
      return run(sql`select lower(c.name) as key, min(c.name) as label, min(c.name) as text, count(*)::int as count
        from work_items w
        left join work_item_components wc on wc.item_id = w.id
        left join project_components c on c.id = wc.component_id
        where ${where} group by lower(c.name)`);
    case "fix version":
      // A subtask's versions are its parent's (Phase 15 D11).
      return run(sql`select lower(v.name) as key, min(v.name) as label, min(v.name) as text, count(*)::int as count
        from work_items w
        join item_types t on t.id = w.item_type_id
        left join work_item_versions wv on wv.item_id = case when t.level = 'subtask' then w.parent_id else w.id end and wv.kind = 'fix'
        left join project_versions v on v.id = wv.version_id
        where ${where} group by lower(v.name)`);
    default: {
      const fieldId = field.slice("field:".length);
      return run(sql`select o.id::text as key, o.name as label, o.name as text, count(*)::int as count
        from work_items w
        left join work_item_field_values fv on fv.item_id = w.id and fv.field_id = ${fieldId}
        left join custom_field_options o on o.id = fv.option_id
        where ${where} group by o.id, o.name`);
    }
  }
}

const CATEGORY_TEXT: Record<StatusCategory, string> = { todo: "to do", in_progress: "in progress", done: "done" };

async function countByField(tx: Transaction, viewer: AuthorizedUser, resolved: Resolved, settings: GadgetSettings["count-by-field"]) {
  let fieldLabel: string;
  let fieldText: string;
  if (settings.field.startsWith("field:")) {
    const [custom] = await tx
      .select({ name: customFields.name, type: customFields.type })
      .from(customFields)
      .where(
        and(
          eq(customFields.id, settings.field.slice(6)),
          eq(customFields.organizationId, viewer.organizationId),
          isNull(customFields.retiredAt),
        ),
      );
    if (!custom || custom.type !== "single-choice") return { refusal: "This gadget's field is no longer in use." };
    fieldLabel = custom.name;
    fieldText = quote(custom.name);
  } else {
    const standard = settings.field as (typeof COUNT_FIELDS)[number];
    fieldLabel = COUNT_FIELD_LABELS[standard];
    fieldText = { labels: "label", components: "component" }[standard as string] ?? standard;
  }
  const rows = await countRows(tx, resolved.condition, settings.field);
  const slices: CountSlice[] = rows.map((row) => {
    const none = row.key === null;
    const label = none
      ? settings.field === "assignee"
        ? "Unassigned"
        : "None"
      : settings.field === "status category"
        ? CATEGORY_LABELS[row.key as StatusCategory]
        : (row.label ?? "");
    const value =
      settings.field === "status category" ? quote(CATEGORY_TEXT[row.key as StatusCategory], true) : quote(row.text ?? "");
    const condition = none ? `${fieldText} is empty` : `${fieldText} = ${value}`;
    return { key: row.key ?? "none", label, count: row.count, href: within(resolved.text, condition) };
  });
  const limit = settings.chart === "pie" ? MAX_PIE_SLICES : MAX_BARS;
  const folded = foldSlices(slices, limit).map((slice) =>
    slice.other ? { ...slice, href: null } : (slices.find((s) => s.key === slice.key) ?? { ...slice, href: null }),
  );
  return {
    fieldLabel,
    chart: settings.chart,
    total: rows.reduce((sum, row) => sum + row.count, 0),
    slices: folded,
  };
}

// ---------------------------------------------------------------------------------------------

/** The viewer's unresolved items, by priority then due date (D21). */
export async function assignedToMe(tx: Transaction, viewer: AuthorizedUser) {
  const where = and(
    eq(workItems.organizationId, viewer.organizationId),
    eq(workItems.assigneeUserId, viewer.id),
    sql`${workflowStatuses.category} <> 'done'`,
    itemFilter(viewer.id, "project.browse"),
  );
  const [{ total }] = await tx
    .select({ total: sql<number>`count(*)::int` })
    .from(workItems)
    .innerJoin(workflowStatuses, eq(workflowStatuses.id, workItems.statusId))
    .where(where);
  const rows = await tx
    .select({
      id: workItems.id,
      number: workItems.number,
      projectKey: projects.key,
      summary: workItems.summary,
      statusName: workflowStatuses.name,
      statusCategory: workflowStatuses.category,
      priorityName: priorities.name,
      dueDate: workItems.dueDate,
    })
    .from(workItems)
    .innerJoin(projects, eq(projects.id, workItems.projectId))
    .innerJoin(workflowStatuses, eq(workflowStatuses.id, workItems.statusId))
    .innerJoin(priorities, eq(priorities.id, workItems.priorityId))
    .where(where)
    .orderBy(desc(priorities.rank), sql`${workItems.dueDate} asc nulls last`, asc(workItems.id))
    .limit(ASSIGNED_ROWS);
  return {
    total,
    href: searchHref("assignee = me and status category != done order by priority desc, due"),
    rows: rows.map((row) => ({
      id: row.id,
      key: formatItemKey(row.projectKey, row.number),
      summary: row.summary,
      statusName: row.statusName,
      statusCategory: row.statusCategory as StatusCategory,
      priorityName: row.priorityName,
      dueDate: row.dueDate,
    })),
  };
}

// ---------------------------------------------------------------------------------------------

export type ActivityEntry = {
  id: string;
  at: Date;
  actorName: string;
  key: string;
  summary: string;
  /** What happened, without description or comment text (C4). */
  text: string;
};

/** Fields whose new value the activity names; others read "changed <field>" (C4). */
const NAMED_VALUES: readonly HistoryField[] = ["status", "status-moved", "assignee", "priority", "type", "resolution", "sprint"];

async function activity(tx: Transaction, viewer: AuthorizedUser, items: SQL, projectIds: string[] | null, limit: number) {
  const inProjects = projectIds
    ? sql`and h.project_id in (${sql.join(projectIds.map((id) => sql`${id}::uuid`), sql`, `)})`
    : sql``;
  const commentProjects = projectIds
    ? sql`and c.project_id in (${sql.join(projectIds.map((id) => sql`${id}::uuid`), sql`, `)})`
    : sql``;
  const scope = sql`(select ${workItems.id} from work_items where ${items})`;
  const rows = await tx.execute<{
    id: string;
    kind: "history" | "comment";
    item_id: string;
    field: string | null;
    to_value: unknown;
    at: Date | string;
    actor_id: string;
  }>(sql`
    (select h.id, 'history' as kind, h.item_id, h.field, h.to_value, h.occurred_at as at, h.actor_user_id as actor_id
      from work_item_history h
      where h.item_id in ${scope} ${inProjects}
      order by h.occurred_at desc, h.id desc limit ${limit + 1})
    union all
    (select c.id, 'comment' as kind, c.item_id, null, null, c.created_at as at, c.author_user_id as actor_id
      from item_comments c
      where c.deleted_at is null and c.item_id in ${scope} ${commentProjects}
      order by c.created_at desc, c.id desc limit ${limit + 1})
    order by at desc, id desc limit ${limit + 1}`);
  const more = rows.length > limit;
  const shown = rows.slice(0, limit);

  const itemIds = [...new Set(shown.map((row) => row.item_id))];
  const actorIds = [...new Set(shown.map((row) => row.actor_id))];
  const ids = (field: string[]) =>
    shown.filter((row) => row.field !== null && field.includes(row.field)).flatMap((row) => (typeof row.to_value === "string" ? [row.to_value] : []));
  const names = async (table: typeof workflowStatuses | typeof priorities | typeof itemTypes | typeof sprints, list: string[]) =>
    list.length === 0
      ? new Map<string, string>()
      : new Map(
          (await tx.select({ id: table.id, name: table.name }).from(table).where(inArray(table.id, list))).map((row) => [row.id, row.name]),
        );
  const [items_, actors, statusNames, priorityNames, typeNames, sprintNames, people, resolutionNames] = await Promise.all([
    itemIds.length === 0
      ? []
      : tx
          .select({ id: workItems.id, number: workItems.number, summary: workItems.summary, key: projects.key })
          .from(workItems)
          .innerJoin(projects, eq(projects.id, workItems.projectId))
          .where(inArray(workItems.id, itemIds)),
    actorIds.length === 0 ? [] : tx.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, actorIds)),
    names(workflowStatuses, ids(["status", "status-moved"])),
    names(priorities, ids(["priority"])),
    names(itemTypes, ids(["type"])),
    names(sprints, ids(["sprint"])),
    (async () => {
      const list = ids(["assignee"]);
      return list.length === 0
        ? new Map<string, string>()
        : new Map((await tx.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, list))).map((r) => [r.id, r.name]));
    })(),
    (async () => {
      const list = ids(["resolution"]);
      if (list.length === 0) return new Map<string, string>();
      const found = await tx.execute<{ id: string; name: string }>(
        sql`select id, name from resolutions where id in (${sql.join(list.map((id) => sql`${id}::uuid`), sql`, `)})`,
      );
      return new Map(found.map((row) => [row.id, row.name]));
    })(),
  ]);
  const itemById = new Map(items_.map((item) => [item.id, item]));
  const actorById = new Map(actors.map((actor) => [actor.id, actor.name]));

  const describe = (row: (typeof shown)[number]): string => {
    if (row.kind === "comment") return "commented";
    const field = row.field as HistoryField;
    const to = typeof row.to_value === "string" ? row.to_value : null;
    if (field === "created") return "created";
    if (field === "description") return "changed the description";
    if (NAMED_VALUES.includes(field)) {
      switch (field) {
        case "status":
        case "status-moved":
          return `changed Status to ${statusNames.get(to ?? "") ?? "a status"}`;
        case "assignee":
          return to ? `assigned it to ${people.get(to) ?? "someone"}` : "unassigned it";
        case "priority":
          return `changed Priority to ${priorityNames.get(to ?? "") ?? "a priority"}`;
        case "type":
          return `changed Type to ${typeNames.get(to ?? "") ?? "a type"}`;
        case "resolution":
          return to ? `set Resolution to ${resolutionNames.get(to) ?? "a resolution"}` : "cleared the resolution";
        case "sprint":
          return to ? `moved it to ${sprintNames.get(to) ?? "a sprint"}` : "moved it to the backlog";
      }
    }
    if (field === "custom-field") return "changed a custom field";
    return `changed ${fieldName(field, {})}`;
  };

  return {
    more,
    entries: shown.flatMap((row): ActivityEntry[] => {
      const item = itemById.get(row.item_id);
      if (!item) return [];
      return [
        {
          id: row.id,
          at: new Date(row.at),
          actorName: actorById.get(row.actor_id) ?? "",
          key: formatItemKey(item.key, item.number),
          summary: item.summary,
          text: describe(row),
        },
      ];
    }),
  };
}

/** The activity gadget's projects the viewer can browse; the others are left out without a word. */
async function activitySource(tx: Transaction, viewer: AuthorizedUser, settings: GadgetSettings["activity"]) {
  if (settings.source.kind === "filter") return resolveSource(tx, viewer, settings.source);
  const rows = await tx
    .select({ id: projects.id, key: projects.key, name: projects.name })
    .from(projects)
    .where(
      and(
        inArray(projects.id, settings.source.projectIds),
        eq(projects.organizationId, viewer.organizationId),
        projectFilter(viewer.id, "project.browse"),
      ),
    )
    .orderBy(asc(projects.key));
  if (rows.length === 0) return { refusal: HIDDEN_PROJECT };
  const ids = rows.map((row) => row.id);
  return {
    condition: and(inArray(workItems.projectId, ids), itemFilter(viewer.id, "project.browse"))!,
    projectIds: ids,
    name: rows.map((row) => row.name).join(", "),
    href: searchHref(`project in (${rows.map((row) => row.key).join(", ")}) order by updated desc`),
    text: null,
  } satisfies Resolved;
}

// ---------------------------------------------------------------------------------------------

export type GadgetView =
  | { id: string; type: GadgetType; title: string; state: "refused"; message: string }
  | { id: string; type: "filter-results"; title: string; state: "ok"; href: string; data: { total: number; capped: boolean; columns: ColumnInfo[]; rows: ResultRow[] } }
  | { id: string; type: "count-by-field"; title: string; state: "ok"; href: string; data: Exclude<Awaited<ReturnType<typeof countByField>>, { refusal: string }> }
  | { id: string; type: "assigned-to-me"; title: string; state: "ok"; href: string; data: Awaited<ReturnType<typeof assignedToMe>> }
  | { id: string; type: "activity"; title: string; state: "ok"; href: string; data: Awaited<ReturnType<typeof activity>> }
  | {
      id: string;
      type: "sprint-burndown";
      title: string;
      state: "ok";
      href: string;
      data: { sprintName: string | null; unit: "estimate" | "count"; estimateUnit: string; report: Awaited<ReturnType<typeof sprintBurndown>> | null };
    }
  | { id: string; type: "created-vs-resolved"; title: string; state: "ok"; href: string; data: { days: number; rows: Awaited<ReturnType<typeof createdResolvedOf>> } }
  | { id: string; type: "text-note"; title: string; state: "ok"; href: null; data: { text: string } };

const titled = (type: GadgetType, name: string | null) => (name ? `${GADGET_LABELS[type]}: ${name}` : GADGET_LABELS[type]);

/** Works out one gadget for a viewer (D17 to D24). */
async function viewGadget(
  database: Database,
  actor: Actor | null,
  id: string,
  gadget: AnyGadget,
  options: { activityLimit?: number },
): Promise<GadgetView> {
  const refused = (message: string, name: string | null = null): GadgetView => ({
    id,
    type: gadget.type,
    title: titled(gadget.type, name),
    state: "refused",
    message,
  });
  switch (gadget.type) {
    case "text-note":
      return { id, type: "text-note", title: GADGET_LABELS["text-note"], state: "ok", href: null, data: { text: gadget.settings.text } };
    case "assigned-to-me":
      return withTransaction(database, async (tx) => {
        const viewer = await requireUser(tx, actor);
        const data = await assignedToMe(tx, viewer);
        return { id, type: "assigned-to-me", title: GADGET_LABELS["assigned-to-me"], state: "ok", href: data.href, data };
      });
    case "filter-results": {
      const { settings } = gadget;
      const source = await withTransaction(database, async (tx) => {
        const viewer = await requireUser(tx, actor);
        const resolved = await resolveSource(tx, viewer, settings.source);
        if ("refusal" in resolved) return resolved;
        const [project] =
          settings.source.kind === "project"
            ? await tx.select({ key: projects.key }).from(projects).where(eq(projects.id, settings.source.projectId))
            : [];
        return { ...resolved, projectKey: project?.key ?? null };
      });
      if ("refusal" in source) return refused(source.refusal);
      const result = await searchItems(database, actor, {
        ...(settings.source.kind === "project" ? { projectKey: source.projectKey!, text: "" } : { filterId: settings.source.filterId }),
        columns: settings.columns.length > 0 ? settings.columns : ["key", "summary", "status"],
      });
      if (result.outcome === "error") return refused(BROKEN_FILTER, source.name);
      return {
        id,
        type: "filter-results",
        title: titled("filter-results", source.name),
        state: "ok",
        href: source.href,
        data: { total: result.total, capped: result.capped, columns: result.columns, rows: result.rows.slice(0, settings.rows) },
      };
    }
    case "count-by-field":
      return withTransaction(database, async (tx) => {
        const viewer = await requireUser(tx, actor);
        const resolved = await resolveSource(tx, viewer, gadget.settings.source);
        if ("refusal" in resolved) return refused(resolved.refusal);
        const data = await countByField(tx, viewer, resolved, gadget.settings);
        if ("refusal" in data) return refused(data.refusal ?? BROKEN_FILTER, resolved.name);
        return { id, type: "count-by-field", title: titled("count-by-field", resolved.name), state: "ok", href: resolved.href, data };
      });
    case "activity":
      return withTransaction(database, async (tx) => {
        const viewer = await requireUser(tx, actor);
        const resolved = await activitySource(tx, viewer, gadget.settings);
        if ("refusal" in resolved) return refused(resolved.refusal);
        const limit = Math.min(Math.max(options.activityLimit ?? ACTIVITY_FIRST, 1), ACTIVITY_MAX);
        const data = await activity(tx, viewer, resolved.condition, resolved.projectIds, limit);
        return { id, type: "activity", title: titled("activity", resolved.name), state: "ok", href: resolved.href, data: { ...data, more: data.more && limit < ACTIVITY_MAX } };
      });
    case "sprint-burndown":
      return withTransaction(database, async (tx) => {
        const viewer = await requireUser(tx, actor);
        const [project] = await tx
          .select()
          .from(projects)
          .where(
            and(
              eq(projects.id, gadget.settings.projectId),
              eq(projects.organizationId, viewer.organizationId),
              projectFilter(viewer.id, "project.browse"),
            ),
          );
        if (!project) return refused(HIDDEN_PROJECT);
        const [active] = await tx
          .select()
          .from(sprints)
          .where(and(eq(sprints.projectId, project.id), eq(sprints.state, "active")));
        const href = `/projects/${project.key}/reports/burndown`;
        const timeZone = await organizationTimeZone(tx, project.organizationId);
        return {
          id,
          type: "sprint-burndown",
          title: titled("sprint-burndown", project.name),
          state: "ok",
          href,
          data: {
            sprintName: active?.name ?? null,
            unit: gadget.settings.unit,
            estimateUnit: project.estimateUnit,
            report: active ? await sprintBurndown(tx, viewer.id, project, active, gadget.settings.unit, timeZone) : null,
          },
        };
      });
    case "created-vs-resolved":
      return withTransaction(database, async (tx) => {
        const viewer = await requireUser(tx, actor);
        const resolved = await resolveSource(tx, viewer, gadget.settings.source);
        if ("refusal" in resolved) return refused(resolved.refusal);
        const timeZone = await organizationTimeZone(tx, viewer.organizationId);
        const to = localDay(Date.now(), timeZone);
        const range = { from: addDays(to, -(gadget.settings.days - 1)), to };
        const rows = await createdResolvedOf(tx, resolved.condition, resolved.projectIds, range, timeZone);
        return {
          id,
          type: "created-vs-resolved",
          title: titled("created-vs-resolved", resolved.name),
          state: "ok",
          href: resolved.href,
          data: { days: gadget.settings.days, rows },
        };
      });
  }
}

/**
 * A dashboard with what each gadget shows the viewer (D16, D17). The dashboard's own check comes
 * first; a gadget that fails for another reason shows a short message instead of stopping the page.
 */
export async function viewDashboard(
  database: Database,
  actor: Actor | null,
  dashboardId: string,
  options: { activity?: { gadgetId: string; limit: number } } = {},
) {
  const dashboard = await getDashboard(database, actor, dashboardId);
  // Settings are read again here for every viewer; the dashboard check above has already passed.
  const settings = await withTransaction(database, async (tx) => {
    const rows = await tx.execute<{ id: string; type: string; settings: unknown }>(
      sql`select id, type, settings from dashboard_gadgets where dashboard_id = ${dashboard.id}`,
    );
    return new Map(rows.map((row) => [row.id, row]));
  });
  const views = await Promise.all(
    dashboard.gadgets.map(async (place): Promise<GadgetView> => {
      const stored = settings.get(place.id);
      const gadget = stored ? parseGadget(stored.type, stored.settings) : null;
      if (!gadget) {
        return { id: place.id, type: place.type, title: GADGET_LABELS[place.type], state: "refused", message: "This gadget's settings need checking by its owner." };
      }
      try {
        return await viewGadget(database, actor, place.id, gadget, {
          activityLimit: options.activity?.gadgetId === place.id ? options.activity.limit : undefined,
        });
      } catch (error) {
        if (error instanceof AppError && error.code !== "not_found") throw error;
        if (error instanceof AppError) {
          return { id: place.id, type: place.type, title: GADGET_LABELS[place.type], state: "refused", message: HIDDEN_PROJECT };
        }
        throw error;
      }
    }),
  );
  return { ...dashboard, views, updatedAt: new Date() };
}

/** What a dashboard's owner chooses from when adding or editing a gadget (D17 to D20). */
export async function getGadgetOptions(database: Database, actor: Actor | null) {
  return withTransaction(database, async (tx) => {
    const viewer = await requireUser(tx, actor);
    const projectRows = await tx
      .select({ id: projects.id, key: projects.key, name: projects.name, template: projects.template })
      .from(projects)
      .where(and(eq(projects.organizationId, viewer.organizationId), projectFilter(viewer.id, "project.browse")))
      .orderBy(asc(projects.key));
    const filterRows = await tx
      .select({ id: savedFilters.id, name: savedFilters.name })
      .from(savedFilters)
      .where(and(eq(savedFilters.organizationId, viewer.organizationId), readableFilter(viewer.id)))
      .orderBy(asc(sql`lower(${savedFilters.name})`));
    const custom = await filterableFields(tx, viewer.organizationId);
    return {
      projects: projectRows,
      filters: filterRows,
      columns: STANDARD_FIELDS.filter((field) => FIELD_DEFINITIONS[field].column).map((field) => ({
        id: field,
        label: FIELD_DEFINITIONS[field].label,
      })),
      countFields: [
        ...COUNT_FIELDS.map((field) => ({ id: field as string, label: COUNT_FIELD_LABELS[field] })),
        ...custom
          .filter((field) => field.type === "single-choice")
          .map((field) => ({ id: `field:${field.id}`, label: field.name })),
      ],
    };
  });
}
