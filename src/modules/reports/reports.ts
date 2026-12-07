import { and, asc, desc, eq, inArray, isNotNull, isNull, sql, type SQL } from "drizzle-orm";

import type { Database } from "@/db";
import { itemTypes, organizations, projectItemTypes, sprints, workflows, workflowStatuses, workItems } from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import { withTransaction, type Transaction } from "@/infrastructure/transactions/with-transaction";
import type { Actor } from "@/modules/permissions/authorize";
import { requireProjectPermission, type AuthorizedProject } from "@/modules/permissions/project-access";
import { visibleInProject } from "@/modules/work-items/hierarchy";
import { formatItemKey } from "@/modules/work-items/item-rules";

import {
  buckets,
  burndown,
  controlChart,
  createdVsResolved,
  cumulative,
  cumulativeFlow,
  dayStart,
  addDays,
  daysBetween,
  localDay,
  parseRange,
  replay,
  sprintReport,
  velocity,
  VELOCITY_SPRINTS,
  WEEKLY_AFTER_DAYS,
  type Change,
  type FlowStatus,
  type ItemHistory,
  type ReportItem,
  type ReportUnit,
  type SprintInfo,
  type StatusCategory,
} from "./report-rules";

/**
 * Project reports (14.1, Phase 16 D5 to D13): each built on request from the history of the items
 * the reader can view now (C1, D26), with statuses read by their category as set now (C2). Nothing
 * is cached or stored. Reading a report needs only `project.browse` (D29).
 */

export const REPORT_KINDS = [
  "burndown",
  "velocity",
  "sprint",
  "cumulative-flow",
  "created-resolved",
  "control-chart",
] as const;
export type ReportKind = (typeof REPORT_KINDS)[number];
/** Reports that need sprints, so only Scrum projects have them (D5). */
export const SPRINT_REPORTS: readonly ReportKind[] = ["burndown", "velocity", "sprint"];

const HISTORY_FIELDS = ["status", "status-moved", "sprint", "estimate"] as const;

export async function organizationTimeZone(tx: Transaction, organizationId: string): Promise<string> {
  const [row] = await tx
    .select({ timeZone: organizations.timeZone })
    .from(organizations)
    .where(eq(organizations.id, organizationId));
  return row.timeZone;
}

/** Items matching a condition on `work_items`, as reports need them. */
export async function loadReportItems(tx: Transaction, condition: SQL): Promise<ReportItem[]> {
  const rows = await tx
    .select({
      id: workItems.id,
      createdAt: workItems.createdAt,
      statusId: workItems.statusId,
      sprintId: workItems.sprintId,
      estimate: workItems.estimate,
      typeId: workItems.itemTypeId,
    })
    .from(workItems)
    .where(condition);
  return rows.map((row) => ({ ...row, createdAt: row.createdAt.getTime() }));
}

/**
 * The status, sprint and estimate changes of some items, oldest first. A project narrows the
 * read to its rows through the project index (D28); the items still decide which are read.
 */
export async function loadChanges(
  tx: Transaction,
  itemIds: readonly string[],
  projectIds: readonly string[] | null,
): Promise<Change[]> {
  if (itemIds.length === 0) return [];
  const rows = await tx.execute<{ item_id: string; field: string; from_value: unknown; to_value: unknown; occurred_at: Date | string }>(sql`
    select h.item_id, h.field, h.from_value, h.to_value, h.occurred_at
    from work_item_history h
    where h.field in (${sql.join(
      HISTORY_FIELDS.map((field) => sql`${field}`),
      sql`, `,
    )})
      ${projectIds ? sql`and h.project_id in (${sql.join(projectIds.map((id) => sql`${id}::uuid`), sql`, `)})` : sql``}
      and h.item_id = any(${sql`${`{${itemIds.join(",")}}`}::uuid[]`})
    order by h.occurred_at, h.id`);
  return rows.map((row) => ({
    itemId: row.item_id,
    field: row.field === "status-moved" ? "status" : (row.field as Change["field"]),
    from: row.from_value,
    to: row.to_value,
    at: new Date(row.occurred_at).getTime(),
  }));
}

/** Every status ever used by some items, by its category as set now (C2), including removed ones. */
export async function loadStatusCategories(
  tx: Transaction,
  items: readonly ReportItem[],
  changes: readonly Change[],
): Promise<Map<string, StatusCategory>> {
  const ids = new Set<string>(items.map((item) => item.statusId));
  for (const change of changes) {
    if (change.field !== "status") continue;
    for (const value of [change.from, change.to]) if (typeof value === "string") ids.add(value);
  }
  if (ids.size === 0) return new Map();
  const rows = await tx
    .select({ id: workflowStatuses.id, category: workflowStatuses.category })
    .from(workflowStatuses)
    .where(inArray(workflowStatuses.id, [...ids]));
  return new Map(rows.map((row) => [row.id, row.category as StatusCategory]));
}

/** Items and their replayed history, for a condition already limited to viewable items. */
export async function loadHistories(
  tx: Transaction,
  condition: SQL,
  projectIds: readonly string[] | null,
): Promise<{ items: ReportItem[]; histories: Map<string, ItemHistory>; categories: Map<string, StatusCategory> }> {
  const items = await loadReportItems(tx, condition);
  const changes = await loadChanges(
    tx,
    items.map((item) => item.id),
    projectIds,
  );
  return { items, histories: replay(items, changes), categories: await loadStatusCategories(tx, items, changes) };
}

function header(authorized: AuthorizedProject) {
  const { project, permissions } = authorized;
  return {
    id: project.id,
    key: project.key,
    name: project.name,
    color: project.color,
    template: project.template,
    estimateUnit: project.estimateUnit,
    mayAdminister: permissions.has("project.administer"),
  };
}

async function browse(tx: Transaction, actor: Actor | null, projectKey: string, kind?: ReportKind) {
  const authorized = await requireProjectPermission(tx, actor, { key: projectKey }, "project.browse");
  // A sprint report of a project without sprints is as missing as an unknown address (D5).
  if (kind && SPRINT_REPORTS.includes(kind) && authorized.project.template !== "scrum") throw new AppError("not_found");
  return { ...authorized, timeZone: await organizationTimeZone(tx, authorized.project.organizationId) };
}

/** Viewable items of a project, as a condition on `work_items`. */
function viewable(userId: string, projectId: string): SQL {
  return and(eq(workItems.projectId, projectId), sql`${workItems.id} in ${visibleInProject(userId, projectId)}`)!;
}

/** Items of the given types only, when any are chosen (D10 to D12). */
function ofTypes(typeIds: readonly string[]): SQL | undefined {
  return typeIds.length > 0 ? inArray(workItems.itemTypeId, [...typeIds]) : undefined;
}

/** Not subtasks: they follow their parent's sprint and are counted through it (D13). */
const notSubtask = sql`(select t.level from item_types t where t.id = ${workItems.itemTypeId}) <> 'subtask'`;

/** Items that were ever in a sprint, or are in it now. */
function everIn(sprintId: string, projectId: string): SQL {
  return sql`(${workItems.sprintId} = ${sprintId} or ${workItems.id} in (
    select h.item_id from work_item_history h
    where h.project_id = ${projectId} and h.field = 'sprint'
      and (h.to_value #>> '{}' = ${sprintId} or h.from_value #>> '{}' = ${sprintId})
  ))`;
}

function sprintInfo(row: typeof sprints.$inferSelect): SprintInfo {
  return {
    id: row.id,
    name: row.name,
    startedAt: row.startedAt!.getTime(),
    completedAt: row.completedAt?.getTime() ?? null,
    startDate: row.startDate!,
    endDate: row.endDate!,
  };
}

/** Sprints that have started: the active one first, then completed ones, latest first. */
async function startedSprints(tx: Transaction, projectId: string) {
  return tx
    .select()
    .from(sprints)
    .where(and(eq(sprints.projectId, projectId), isNull(sprints.deletedAt), isNotNull(sprints.startedAt)))
    .orderBy(sql`${sprints.state} = 'active' desc`, desc(sprints.completedAt), desc(sprints.startedAt));
}

/** The chosen sprint, or the active one, or the last completed (D7, D9). Null when none has started. */
async function chooseSprint(tx: Transaction, projectId: string, sprintId: string | undefined) {
  const started = await startedSprints(tx, projectId);
  if (sprintId) {
    const chosen = started.find((row) => row.id === sprintId);
    if (!chosen) throw new AppError("not_found");
    return { chosen, started };
  }
  return { chosen: started[0] ?? null, started };
}

const sprintChoices = (rows: (typeof sprints.$inferSelect)[]) =>
  rows.map((row) => ({ id: row.id, name: row.name, state: row.state }));

/** The item types a project uses, for the type limit (D10 to D12). */
async function projectTypes(tx: Transaction, projectId: string) {
  return tx
    .select({ id: itemTypes.id, name: itemTypes.name })
    .from(projectItemTypes)
    .innerJoin(itemTypes, eq(itemTypes.id, projectItemTypes.itemTypeId))
    .where(eq(projectItemTypes.projectId, projectId))
    .orderBy(asc(itemTypes.name));
}

/** The Reports page: which reports the project has (D5). */
export async function listReports(database: Database, actor: Actor | null, input: { projectKey: string }) {
  return withTransaction(database, async (tx) => {
    const authorized = await browse(tx, actor, input.projectKey);
    const kinds = REPORT_KINDS.filter((kind) => authorized.project.template === "scrum" || !SPRINT_REPORTS.includes(kind));
    return { project: header(authorized), kinds };
  });
}

/** Keys and summaries of some viewable items, with their status and type now. */
async function describeItems(tx: Transaction, projectKey: string, ids: readonly string[]) {
  if (ids.length === 0) return new Map<string, { key: string; summary: string; statusName: string; statusCategory: StatusCategory; typeName: string }>();
  const rows = await tx
    .select({
      id: workItems.id,
      number: workItems.number,
      summary: workItems.summary,
      statusName: workflowStatuses.name,
      statusCategory: workflowStatuses.category,
      typeName: itemTypes.name,
    })
    .from(workItems)
    .innerJoin(workflowStatuses, eq(workflowStatuses.id, workItems.statusId))
    .innerJoin(itemTypes, eq(itemTypes.id, workItems.itemTypeId))
    .where(inArray(workItems.id, [...ids]));
  return new Map(
    rows.map((row) => [
      row.id,
      {
        key: formatItemKey(projectKey, row.number),
        summary: row.summary,
        statusName: row.statusName,
        statusCategory: row.statusCategory as StatusCategory,
        typeName: row.typeName,
      },
    ]),
  );
}

/** A sprint's burndown for the reader (D7). */
export async function sprintBurndown(
  tx: Transaction,
  userId: string,
  project: { id: string; key: string },
  sprint: typeof sprints.$inferSelect,
  unit: ReportUnit,
  timeZone: string,
  now = Date.now(),
) {
  const { histories, categories } = await loadHistories(
    tx,
    and(viewable(userId, project.id), notSubtask, everIn(sprint.id, project.id))!,
    [project.id],
  );
  const result = burndown({ sprint: sprintInfo(sprint), histories, categories, unit, timeZone, now });
  const described = await describeItems(
    tx,
    project.key,
    result.changes.map((change) => change.itemId),
  );
  return {
    ...result,
    changes: result.changes.map((change) => ({ ...change, key: described.get(change.itemId)?.key ?? "" })),
  };
}

export async function getBurndown(
  database: Database,
  actor: Actor | null,
  input: { projectKey: string; sprintId?: string; unit: ReportUnit },
) {
  return withTransaction(database, async (tx) => {
    const authorized = await browse(tx, actor, input.projectKey, "burndown");
    const { chosen, started } = await chooseSprint(tx, authorized.project.id, input.sprintId);
    return {
      project: header(authorized),
      sprints: sprintChoices(started),
      sprint: chosen ? sprintChoices([chosen])[0] : null,
      report: chosen
        ? await sprintBurndown(tx, authorized.user.id, authorized.project, chosen, input.unit, authorized.timeZone)
        : null,
    };
  });
}

export async function getVelocity(database: Database, actor: Actor | null, input: { projectKey: string; unit: ReportUnit }) {
  return withTransaction(database, async (tx) => {
    const authorized = await browse(tx, actor, input.projectKey, "velocity");
    const { project, user } = authorized;
    const completed = (
      await tx
        .select()
        .from(sprints)
        .where(and(eq(sprints.projectId, project.id), eq(sprints.state, "completed")))
        .orderBy(desc(sprints.completedAt))
        .limit(VELOCITY_SPRINTS)
    ).reverse();
    const ids = completed.map((row) => row.id);
    const { histories, categories } =
      ids.length === 0
        ? { histories: new Map(), categories: new Map() }
        : await loadHistories(
            tx,
            and(viewable(user.id, project.id), notSubtask, sql`(${sql.join(ids.map((id) => everIn(id, project.id)), sql` or `)})`)!,
            [project.id],
          );
    return {
      project: header(authorized),
      ...velocity({ sprints: completed.map(sprintInfo), histories, categories, unit: input.unit }),
    };
  });
}

export async function getSprintReport(
  database: Database,
  actor: Actor | null,
  input: { projectKey: string; sprintId?: string; unit: ReportUnit },
) {
  return withTransaction(database, async (tx) => {
    const authorized = await browse(tx, actor, input.projectKey, "sprint");
    const { project, user } = authorized;
    const { chosen, started } = await chooseSprint(tx, project.id, input.sprintId);
    if (!chosen) return { project: header(authorized), sprints: [], sprint: null, report: null };
    const { histories, categories } = await loadHistories(
      tx,
      and(viewable(user.id, project.id), notSubtask, everIn(chosen.id, project.id))!,
      [project.id],
    );
    const lists = sprintReport({ sprint: sprintInfo(chosen), histories, categories, now: Date.now() });
    const described = await describeItems(tx, project.key, [...histories.keys()]);
    const rows = (list: typeof lists.completed) =>
      list
        .map((row) => ({ ...row, ...described.get(row.itemId)! }))
        .sort((a, b) => a.key.localeCompare(b.key, "en", { numeric: true }));
    return {
      project: header(authorized),
      sprints: sprintChoices(started),
      sprint: { ...sprintChoices([chosen])[0], goal: chosen.goal, startDate: chosen.startDate, endDate: chosen.endDate },
      report: {
        completed: rows(lists.completed),
        notCompleted: rows(lists.notCompleted),
        removed: rows(lists.removed),
      },
      burndown: await sprintBurndown(tx, user.id, project, chosen, input.unit, authorized.timeZone),
    };
  });
}

type RangeInput = { projectKey: string; from?: string | null; to?: string | null; typeIds: readonly string[] };

/**
 * The range from the address, in the organization's days: the last 30 by default (D10). One the
 * wrong way round or over 365 days falls back to the default and says so (D27).
 */
function rangeOf(input: { from?: string | null; to?: string | null }, timeZone: string) {
  const today = localDay(Date.now(), timeZone);
  const range = parseRange(input, today);
  return range ? { ...range, refused: false } : { ...parseRange({}, today)!, refused: true };
}

/** A range's instants in the organization's time zone, never past now. */
function instants(range: { from: string; to: string }, timeZone: string) {
  return { start: dayStart(range.from, timeZone), end: dayStart(addDays(range.to, 1), timeZone) };
}

/** The types chosen, kept only if the project uses them, so an unknown ID is ignored. */
async function chosenTypes(tx: Transaction, projectId: string, typeIds: readonly string[]) {
  const types = await projectTypes(tx, projectId);
  return { types, chosen: types.filter((type) => typeIds.includes(type.id)).map((type) => type.id) };
}

export async function getCumulativeFlow(database: Database, actor: Actor | null, input: RangeInput) {
  return withTransaction(database, async (tx) => {
    const authorized = await browse(tx, actor, input.projectKey, "cumulative-flow");
    const { project, user, timeZone } = authorized;
    const range = rangeOf(input, timeZone);
    const { types, chosen } = await chosenTypes(tx, project.id, input.typeIds);
    const { histories, categories } = await loadHistories(tx, and(viewable(user.id, project.id), ofTypes(chosen))!, [
      project.id,
    ]);
    const workflow = await tx
      .select({
        id: workflowStatuses.id,
        name: workflowStatuses.name,
        category: workflowStatuses.category,
        position: workflowStatuses.position,
        removedAt: workflowStatuses.removedAt,
      })
      .from(workflowStatuses)
      .innerJoin(workflows, eq(workflows.id, workflowStatuses.workflowId))
      .where(eq(workflows.projectId, project.id));
    // Removed statuses only when an item was in one; they keep their place, after the live ones.
    const used = new Set(
      [...histories.values()].flatMap((history) => [
        history.item.statusId,
        ...history.status.list.flatMap((change) => [change.from, change.to]),
      ]),
    );
    const statuses: FlowStatus[] = workflow
      .filter((status) => status.removedAt === null || used.has(status.id))
      .map((status) => ({
        id: status.id,
        name: status.removedAt ? `${status.name} (removed)` : status.name,
        category: (categories.get(status.id) ?? status.category) as StatusCategory,
        position: status.position + (status.removedAt ? 10_000 : 0),
      }));
    return {
      project: header(authorized),
      types,
      chosenTypes: chosen,
      range,
      ...cumulativeFlow({
        histories,
        statuses,
        days: daysBetween(range.from, range.to),
        timeZone,
        now: Date.now(),
      }),
    };
  });
}

/** Created and resolved per day or week for the items of a condition (D11, D23). */
export async function createdResolvedOf(
  tx: Transaction,
  condition: SQL,
  projectIds: readonly string[] | null,
  range: { from: string; to: string },
  timeZone: string,
) {
  const { histories, categories } = await loadHistories(tx, condition, projectIds);
  return createdVsResolved({ histories, categories, buckets: buckets(range.from, range.to, timeZone) });
}

export async function getCreatedVsResolved(
  database: Database,
  actor: Actor | null,
  input: RangeInput & { cumulative: boolean },
) {
  return withTransaction(database, async (tx) => {
    const authorized = await browse(tx, actor, input.projectKey, "created-resolved");
    const { project, user, timeZone } = authorized;
    const range = rangeOf(input, timeZone);
    const { types, chosen } = await chosenTypes(tx, project.id, input.typeIds);
    const rows = await createdResolvedOf(tx, and(viewable(user.id, project.id), ofTypes(chosen))!, [project.id], range, timeZone);
    return {
      project: header(authorized),
      types,
      chosenTypes: chosen,
      range,
      cumulative: input.cumulative,
      weekly: daysBetween(range.from, range.to).length > WEEKLY_AFTER_DAYS,
      rows: input.cumulative ? cumulative(rows) : rows,
    };
  });
}

export async function getControlChart(database: Database, actor: Actor | null, input: RangeInput) {
  return withTransaction(database, async (tx) => {
    const authorized = await browse(tx, actor, input.projectKey, "control-chart");
    const { project, user, timeZone } = authorized;
    const range = rangeOf(input, timeZone);
    const { types, chosen } = await chosenTypes(tx, project.id, input.typeIds);
    const { start, end } = instants(range, timeZone);
    // Only items in a Done category now or with a status change in range can have a dot.
    const { histories, categories } = await loadHistories(tx, and(viewable(user.id, project.id), ofTypes(chosen))!, [
      project.id,
    ]);
    const result = controlChart({ histories, categories, from: start, to: Math.min(end, Date.now() + 1) });
    const described = await describeItems(
      tx,
      project.key,
      result.points.map((point) => point.itemId),
    );
    return {
      project: header(authorized),
      types,
      chosenTypes: chosen,
      range,
      ...result,
      points: result.points.map((point) => ({
        ...point,
        /** Where the dot sits across the range, from 0 to 1. */
        position: Math.min(1, Math.max(0, (point.doneAt - start) / Math.max(1, end - start))),
        day: localDay(point.doneAt, timeZone),
        key: described.get(point.itemId)?.key ?? "",
        summary: described.get(point.itemId)?.summary ?? "",
      })),
    };
  });
}
