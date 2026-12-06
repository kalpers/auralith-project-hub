import { and, asc, count, desc, eq, inArray, isNull, max, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import type { Database } from "@/db";
import {
  boards,
  itemTypes,
  priorities,
  projectItemTypes,
  sprints,
  users,
  workflowStatuses,
  workItems,
} from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import type { JsonValue } from "@/infrastructure/idempotency/request-hash";
import { runIdempotent } from "@/infrastructure/idempotency/run-idempotent";
import { withTransaction, type Transaction } from "@/infrastructure/transactions/with-transaction";
import { writeAuditEvent } from "@/modules/auditing/write-audit-event";
import { RECENT_HOURS } from "@/modules/boards/board-rules";
import { backlogColumn, sprintSummary } from "@/modules/boards/boards";
import { rankOrder } from "@/modules/boards/item-ranks";
import { quickFilterConditions } from "@/modules/filters/saved-filters";
import { announceProjectChange } from "@/modules/live-updates/live-events";
import { announceSprint } from "@/modules/notifications/notification-events";
import { requireUser, type Actor } from "@/modules/permissions/authorize";
import { itemAccess, itemFilter } from "@/modules/permissions/item-access";
import { requireProjectPermission, type AuthorizedProject } from "@/modules/permissions/project-access";
import {
  PROJECT_PERMISSIONS,
  type ProjectPermission,
} from "@/modules/permissions/project-permissions";
import {
  epicIdOf,
  epicsById,
  listEpicChoices,
  progressOf,
  progressOfEpics,
  visibleInProject,
} from "@/modules/work-items/hierarchy";
import { writeHistoryForItems } from "@/modules/work-items/history";
import { DEFAULT_PRIORITY, formatItemKey } from "@/modules/work-items/item-rules";
import { typeOrder } from "@/modules/work-items/item-types";
import { loadWorkflow } from "@/modules/workflows/workflows";

import {
  backlogSearch,
  defaultSprintName,
  MAX_PLANNED_SPRINTS,
  MAX_SPRINT_ITEMS,
  normalizeSprintGoal,
  normalizeSprintName,
  validSprintDates,
  type BacklogView,
} from "./sprint-rules";

export type SprintRow = typeof sprints.$inferSelect;

/** Why a sprint command was refused, for the screen to say. Only for people who can see the project. */
export type SprintRefusal =
  | "planned-limit"
  | "active-exists"
  | "sprint-full"
  | "not-plannable"
  | "not-active";

/** A sprint change the rules don't allow (D3 to D7). Rolls the command back. */
export class SprintRefusedError extends AppError {
  constructor(readonly reason: SprintRefusal) {
    super("conflict");
    this.name = "SprintRefusedError";
  }
}

/** Only Scrum projects have sprints (1.3, D16); elsewhere a sprint is not found, as a missing one. */
function requireScrum(project: AuthorizedProject["project"]): void {
  if (project.template !== "scrum") throw new AppError("not_found");
}

/**
 * A sprint and its project, for someone with `permission` there. Missing, deleted and hidden
 * sprints are all not found. With `lock`, the sprint row is locked for the change, after the project
 * is authorized and before any item row (the order every sprint command takes).
 */
export async function requireSprint(
  tx: Transaction,
  actor: Actor | null,
  sprintId: string,
  permission: ProjectPermission,
  options: { lock?: boolean } = {},
): Promise<AuthorizedProject & { sprint: SprintRow }> {
  const user = await requireUser(tx, actor);
  const [found] = await tx
    .select({ projectId: sprints.projectId, organizationId: sprints.organizationId })
    .from(sprints)
    .where(eq(sprints.id, sprintId));
  if (!found || found.organizationId !== user.organizationId) throw new AppError("not_found");
  const authorized = await requireProjectPermission(tx, actor, { id: found.projectId }, permission);
  requireScrum(authorized.project);
  const query = tx.select().from(sprints).where(eq(sprints.id, sprintId)).$dynamic();
  const [sprint] = options.lock ? await query.for("update") : await query;
  if (!sprint || sprint.deletedAt !== null) throw new AppError("not_found");
  return { ...authorized, sprint };
}

/** How many items a sprint holds, hidden ones included, for the cap (D3). */
export async function sprintItemCount(tx: Transaction, sprintId: string): Promise<number> {
  const [{ total }] = await tx
    .select({ total: count() })
    .from(workItems)
    .where(eq(workItems.sprintId, sprintId));
  return total;
}

/**
 * The people assigned items in a sprint, its subtasks' included, for its notices (Phase 13 C1).
 * Their access is checked when the notices are made.
 */
export async function sprintAssignees(tx: Transaction, sprintId: string): Promise<string[]> {
  const rows = await tx
    .selectDistinct({ id: workItems.assigneeUserId })
    .from(workItems)
    .where(
      and(
        sql`${workItems.assigneeUserId} is not null`,
        sql`(${workItems.sprintId} = ${sprintId} or ${workItems.parentId} in (select p.id from work_items p where p.sprint_id = ${sprintId}))`,
      ),
    );
  return rows.map((row) => row.id!).sort();
}

/** Locks a sprint that items are being planned into, and checks it may take `adding` more (D3, D4). */
export async function lockSprintForPlanning(
  tx: Transaction,
  projectId: string,
  sprintId: string,
  adding: number,
): Promise<SprintRow> {
  const [sprint] = await tx
    .select()
    .from(sprints)
    .where(and(eq(sprints.id, sprintId), eq(sprints.projectId, projectId)))
    .for("update");
  if (!sprint || sprint.deletedAt !== null) throw new AppError("validation_failed");
  if (sprint.state === "completed") throw new SprintRefusedError("not-plannable");
  if (adding > 0 && (await sprintItemCount(tx, sprint.id)) + adding > MAX_SPRINT_ITEMS) {
    throw new SprintRefusedError("sprint-full");
  }
  return sprint;
}

async function nextPosition(tx: Transaction, projectId: string): Promise<number> {
  const [{ last }] = await tx
    .select({ last: max(sprints.position) })
    .from(sprints)
    .where(and(eq(sprints.projectId, projectId), eq(sprints.state, "planned"), isNull(sprints.deletedAt)));
  return (last ?? -1) + 1;
}

/**
 * Adds a planned sprint, inside a caller's transaction that has locked the project row. At the end
 * of the planned sprints, or first among them. Named "KEY Sprint N" unless a name is given (D3).
 */
export async function insertPlannedSprint(
  tx: Transaction,
  project: { id: string; organizationId: string; key: string },
  options: { name: string | null; first?: boolean },
): Promise<SprintRow> {
  const [{ planned }] = await tx
    .select({ planned: count() })
    .from(sprints)
    .where(and(eq(sprints.projectId, project.id), eq(sprints.state, "planned"), isNull(sprints.deletedAt)));
  if (planned >= MAX_PLANNED_SPRINTS) throw new SprintRefusedError("planned-limit");
  const [{ made }] = await tx.select({ made: count() }).from(sprints).where(eq(sprints.projectId, project.id));
  let position = await nextPosition(tx, project.id);
  if (options.first) {
    const [{ least }] = await tx
      .select({ least: sql<number | null>`min(${sprints.position})` })
      .from(sprints)
      .where(and(eq(sprints.projectId, project.id), eq(sprints.state, "planned"), isNull(sprints.deletedAt)));
    // Positions may go below zero; only their order matters.
    position = least === null ? 0 : Number(least) - 1;
  }
  const [sprint] = await tx
    .insert(sprints)
    .values({
      organizationId: project.organizationId,
      projectId: project.id,
      name: options.name ?? defaultSprintName(project.key, made + 1),
      position,
    })
    .returning();
  return sprint;
}

/** Creates a planned sprint, with `sprints.manage` (5.2, D3, D4). */
export async function createSprint(
  database: Database,
  actor: Actor | null,
  input: { projectId: string; name: string | null },
): Promise<{ sprintId: string }> {
  return withTransaction(database, async (tx) => {
    // The project row lock makes two creations take turns, for the limit and positions.
    const { project } = await requireProjectPermission(tx, actor, { id: input.projectId }, "sprints.manage", {
      lock: true,
    });
    requireScrum(project);
    const name = input.name === null || input.name.trim() === "" ? null : normalizeSprintName(input.name);
    if (input.name !== null && input.name.trim() !== "" && !name) throw new AppError("validation_failed");
    const sprint = await insertPlannedSprint(tx, project, { name });
    await announceProjectChange(tx, { projectId: project.id, change: "sprint" });
    return { sprintId: sprint.id };
  });
}

export type SprintDetails = {
  name: string;
  goal: string;
  startDate: string | null;
  endDate: string | null;
};

/** Checked details, or a validation failure. A running sprint needs both dates (D3, D5). */
function checkDetails(details: SprintDetails, datesRequired: boolean) {
  const name = normalizeSprintName(details.name);
  const goal = normalizeSprintGoal(details.goal);
  if (!name || goal === null || !validSprintDates(details.startDate, details.endDate, datesRequired)) {
    throw new AppError("validation_failed");
  }
  return { name, goal, startDate: details.startDate, endDate: details.endDate };
}

/** Renames, re-dates or sets the goal of a planned or active sprint (D7). */
export async function updateSprint(
  database: Database,
  actor: Actor | null,
  input: { sprintId: string; expectedVersion: number; details: SprintDetails },
): Promise<void> {
  await withTransaction(database, async (tx) => {
    const { project, sprint } = await requireSprint(tx, actor, input.sprintId, "sprints.manage", { lock: true });
    if (sprint.state === "completed") throw new SprintRefusedError("not-plannable");
    if (sprint.version !== input.expectedVersion) throw new AppError("conflict");
    const details = checkDetails(input.details, sprint.state === "active");
    await tx
      .update(sprints)
      .set({ ...details, version: sql`${sprints.version} + 1` })
      .where(eq(sprints.id, sprint.id));
    await announceProjectChange(tx, { projectId: project.id, change: "sprint" });
  });
}

/** Moves a planned sprint one place earlier or later among the planned ones (D7). */
export async function moveSprint(
  database: Database,
  actor: Actor | null,
  input: { sprintId: string; expectedVersion: number; direction: "up" | "down" },
): Promise<void> {
  await withTransaction(database, async (tx) => {
    const { project, sprint } = await requireSprint(tx, actor, input.sprintId, "sprints.manage");
    if (sprint.state !== "planned") throw new SprintRefusedError("not-plannable");
    // Every planned sprint, locked in one order, so two reorders take turns.
    const planned = await tx
      .select()
      .from(sprints)
      .where(and(eq(sprints.projectId, project.id), eq(sprints.state, "planned"), isNull(sprints.deletedAt)))
      .orderBy(asc(sprints.id))
      .for("update");
    const ordered = planned.sort(
      (a, b) => a.position - b.position || a.createdAt.getTime() - b.createdAt.getTime(),
    );
    const at = ordered.findIndex((row) => row.id === sprint.id);
    if (at === -1 || ordered[at].version !== input.expectedVersion) throw new AppError("conflict");
    const to = input.direction === "up" ? at - 1 : at + 1;
    if (to < 0 || to >= ordered.length) return;
    [ordered[at], ordered[to]] = [ordered[to], ordered[at]];
    // Renumbered in their new order, so equal positions can't leave two stuck together.
    for (const [position, row] of ordered.entries()) {
      if (row.position !== position || row.id === sprint.id) {
        await tx
          .update(sprints)
          .set({ position, version: sql`${sprints.version} + 1` })
          .where(eq(sprints.id, row.id));
      }
    }
    await announceProjectChange(tx, { projectId: project.id, change: "sprint" });
  });
}

/**
 * Deletes a planned sprint (D7): its items go back to the backlog, hidden ones too (C2), each with
 * a history row. The sprint is kept, marked deleted, so history can still name it.
 */
export async function deleteSprint(
  database: Database,
  actor: Actor | null,
  input: { sprintId: string; expectedVersion: number },
): Promise<void> {
  await withTransaction(database, async (tx) => {
    const { user, project, sprint } = await requireSprint(tx, actor, input.sprintId, "sprints.manage", {
      lock: true,
    });
    if (sprint.state !== "planned") throw new SprintRefusedError("not-plannable");
    if (sprint.version !== input.expectedVersion) throw new AppError("conflict");
    const items = await tx
      .select({ id: workItems.id, organizationId: workItems.organizationId, projectId: workItems.projectId })
      .from(workItems)
      .where(eq(workItems.sprintId, sprint.id))
      .orderBy(asc(workItems.id))
      .for("no key update");
    if (items.length > 0) {
      await tx
        .update(workItems)
        .set({ sprintId: null, version: sql`${workItems.version} + 1`, updatedAt: sql`now()` })
        .where(eq(workItems.sprintId, sprint.id));
      await writeHistoryForItems(tx, items, user.id, () => ({ field: "sprint", from: sprint.id, to: null }));
    }
    await tx
      .update(sprints)
      .set({ deletedAt: sql`now()`, version: sql`${sprints.version} + 1` })
      .where(eq(sprints.id, sprint.id));
    await writeAuditEvent(tx, {
      organizationId: project.organizationId,
      event: "sprints.deleted",
      actor: { type: "user", userId: user.id },
      target: { type: "sprint", id: sprint.id },
      sbuId: project.sbuId,
      requestId: actor?.requestId,
      details: { itemsMoved: items.length },
    });
    await announceProjectChange(tx, { projectId: project.id, change: "sprint" });
  });
}

/** Whether an error is a second sprint becoming active at the same moment (D1). */
function isSecondActive(error: unknown): boolean {
  let cause = error;
  for (let depth = 0; depth < 5 && cause instanceof Error; depth += 1) {
    const { code, constraint_name } = cause as { code?: unknown; constraint_name?: unknown };
    if (code === "23505" && constraint_name === "sprints_one_active_unique") return true;
    cause = cause.cause;
  }
  return false;
}

/**
 * Starts a planned sprint (5.2, 5.3, D5), with `sprints.manage`, when no other is active. The
 * details are confirmed as it starts, and both dates are needed. A retry with the same key starts
 * it once.
 */
export async function startSprint(
  database: Database,
  actor: Actor | null,
  input: { sprintId: string; expectedVersion: number; details: SprintDetails; requestKey: string },
): Promise<{ sprintId: string }> {
  try {
    return await withTransaction(database, async (tx) => {
      const user = await requireUser(tx, actor);
      const { requestKey, ...request } = input;
      let authorized: Awaited<ReturnType<typeof requireSprint>> | undefined;
      return runIdempotent(tx, {
        organizationId: user.organizationId,
        actorUserId: user.id,
        operation: "sprints.start",
        key: requestKey,
        input: request as unknown as JsonValue,
        authorize: async () => {
          authorized = await requireSprint(tx, actor, input.sprintId, "sprints.manage", { lock: true });
        },
        execute: async () => {
          const { project, sprint } = authorized!;
          if (sprint.state !== "planned") throw new SprintRefusedError("not-plannable");
          if (sprint.version !== input.expectedVersion) throw new AppError("conflict");
          const details = checkDetails(input.details, true);
          const [active] = await tx
            .select({ id: sprints.id })
            .from(sprints)
            .where(and(eq(sprints.projectId, project.id), eq(sprints.state, "active")));
          if (active) throw new SprintRefusedError("active-exists");
          await tx
            .update(sprints)
            .set({ ...details, state: "active", startedAt: sql`now()`, version: sql`${sprints.version} + 1` })
            .where(eq(sprints.id, sprint.id));
          await writeAuditEvent(tx, {
            organizationId: project.organizationId,
            event: "sprints.started",
            actor: { type: "user", userId: user.id },
            target: { type: "sprint", id: sprint.id },
            sbuId: project.sbuId,
            requestId: actor?.requestId,
            details: {},
          });
          await announceProjectChange(tx, { projectId: project.id, change: "sprint" });
          // Its assignees hear of it after commit (11.2, Phase 13 C1).
          await announceSprint(tx, project, {
            sprintId: sprint.id,
            change: "started",
            actorUserId: user.id,
            assignees: await sprintAssignees(tx, sprint.id),
          });
          return { sprintId: sprint.id };
        },
      });
    });
  } catch (error) {
    if (isSecondActive(error)) throw new SprintRefusedError("active-exists");
    throw error;
  }
}

/** A project's active sprint, if it has one. */
export async function activeSprint(tx: Transaction, projectId: string): Promise<SprintRow | null> {
  const [sprint] = await tx
    .select()
    .from(sprints)
    .where(and(eq(sprints.projectId, projectId), eq(sprints.state, "active")));
  return sprint ?? null;
}

/** The sprints items can be planned into: the active one, then planned ones in order (D8). */
export async function plannableSprints(tx: Transaction, projectId: string): Promise<SprintRow[]> {
  return tx
    .select()
    .from(sprints)
    .where(
      and(
        eq(sprints.projectId, projectId),
        inArray(sprints.state, ["planned", "active"]),
        isNull(sprints.deletedAt),
      ),
    )
    .orderBy(desc(sql`${sprints.state} = 'active'`), asc(sprints.position), asc(sprints.createdAt));
}

const assignee = alias(users, "assignee");
const parent = alias(workItems, "parent");

/** A backlog section: a sprint's ID, or "backlog". */
export const BACKLOG_SECTION = "backlog";

type BacklogContext = AuthorizedProject & {
  board: typeof boards.$inferSelect | null;
  kind: "scrum" | "kanban";
};

async function backlogContext(tx: Transaction, actor: Actor | null, projectKey: string): Promise<BacklogContext> {
  const authorized = await requireProjectPermission(tx, actor, { key: projectKey }, "project.browse");
  const [board] = await tx.select().from(boards).where(eq(boards.projectId, authorized.project.id));
  if (authorized.project.template === "scrum") return { ...authorized, board: board ?? null, kind: "scrum" };
  if (board?.kind === "kanban" && board.backlogEnabled) return { ...authorized, board, kind: "kanban" };
  // Kanban without a backlog, and Basic projects, have none (1.3, 5.6).
  throw new AppError("not_found");
}

/**
 * A Scrum project's backlog (5.1, D8 to D12), or a Kanban project's when it has one (5.6, D17): the
 * reader's visible items in sections, ranked, with totals per section of what they can view.
 *
 * - Scrum: the active sprint, planned sprints in order, then the backlog. Rows are standard items
 *   other than epics; subtasks follow their parent and show as a count. The backlog leaves out Done
 *   items and holds items left in completed sprints that aren't Done.
 * - Kanban: one section, the items in the board's first column, subtasks included, epics not.
 *
 * Totals are taken before the quick filters. Each sprint shows all its rows; the backlog its first
 * `rows`. With `onlyItemId`, the same read limited to one row, for a live update (D23).
 */
async function readBacklog(tx: Transaction, context: BacklogContext, view: BacklogView, onlyItemId?: string) {
  const { user, project, permissions, kind } = context;
  const sprintRows = kind === "scrum" ? await plannableSprints(tx, project.id) : [];
  const column = kind === "kanban" ? await backlogColumn(tx, context.board!.id) : null;

  const section =
    kind === "scrum"
      ? sql<string>`case when ${sprints.state} in ('planned', 'active') and ${sprints.deletedAt} is null then ${workItems.sprintId}::text else ${BACKLOG_SECTION} end`
      : sql<string>`${BACKLOG_SECTION}`;
  const shown = and(
    eq(workItems.projectId, project.id),
    itemFilter(user.id, "project.browse", project.id),
    sql`${itemTypes.level} <> 'epic'`,
    kind === "scrum"
      ? and(
          eq(itemTypes.level, "standard"),
          sql`(${section} <> ${BACKLOG_SECTION} or ${workflowStatuses.category} <> 'done')`,
        )
      : column && column.statusIds.length > 0
        ? inArray(workItems.statusId, column.statusIds)
        : sql`false`,
  );
  const totals = await tx
    .select({
      section: section.as("section"),
      total: count(),
      estimate: sql<string | null>`sum(${workItems.estimate})`,
      unestimated: sql<number>`(count(*) filter (where ${workItems.estimate} is null))::int`,
    })
    .from(workItems)
    .innerJoin(itemTypes, eq(itemTypes.id, workItems.itemTypeId))
    .innerJoin(workflowStatuses, eq(workflowStatuses.id, workItems.statusId))
    .leftJoin(sprints, eq(sprints.id, workItems.sprintId))
    .where(shown)
    .groupBy(sql`1`);

  const filters: SQL[] = [];
  if (view.filters.includes("mine")) filters.push(eq(workItems.assigneeUserId, user.id));
  if (view.filters.includes("recent")) {
    filters.push(sql`${workItems.updatedAt} > now() - make_interval(hours => ${RECENT_HOURS}::int)`);
  }
  const search = backlogSearch(view.text, project.key);
  if (search) {
    filters.push(
      search.number === null
        ? sql`lower(${workItems.summary}) like ${search.pattern}`
        : sql`(${workItems.number} = ${search.number} or lower(${workItems.summary}) like ${search.pattern})`,
    );
  }
  // By epic (Phase 9 D19). An epic the reader can't view counts as none, and asking for one by
  // number matches nothing, as for a missing one.
  const visibleEpic = (id: SQL) => sql`${id} in ${visibleInProject(user.id, project.id)}`;
  if (view.epic === "none") {
    filters.push(sql`(${epicIdOf()} is null or not ${visibleEpic(epicIdOf())})`);
  } else if (view.epic !== undefined) {
    filters.push(
      sql`${epicIdOf()} = (select e.id from work_items e join item_types et on et.id = e.item_type_id
        where e.project_id = ${project.id} and e.number = ${view.epic} and et.level = 'epic'
          and ${visibleEpic(sql`e.id`)})`,
    );
  }
  // Saved filters chosen as quick filters (Phase 14 D22), under the reader's own access.
  const { quickFilters, conditions } = await quickFilterConditions(
    tx,
    user,
    project,
    view.saved ?? [],
    permissions.has("project.administer"),
  );
  filters.push(...conditions);
  const matching = await tx
    .select({ section: section.as("section"), total: count() })
    .from(workItems)
    .innerJoin(itemTypes, eq(itemTypes.id, workItems.itemTypeId))
    .innerJoin(workflowStatuses, eq(workflowStatuses.id, workItems.statusId))
    .leftJoin(sprints, eq(sprints.id, workItems.sprintId))
    .where(and(shown, ...filters))
    .groupBy(sql`1`);
  const matchingOf = new Map(matching.map((row) => [row.section, row.total]));
  const totalsOf = new Map(
    totals.map((row) => [
      row.section,
      { count: row.total, estimate: Number(row.estimate ?? 0), unestimated: row.unestimated },
    ]),
  );
  const totalsFor = (id: string) => ({
    ...(totalsOf.get(id) ?? { count: 0, estimate: 0, unestimated: 0 }),
    matching: matchingOf.get(id) ?? 0,
  });

  const ranked = tx
    .select({
      itemId: sql<string>`${workItems.id}`.as("ranked_item_id"),
      section: sql<string>`${section}`.as("ranked_section"),
      position: sql<number>`(row_number() over (partition by ${section} order by ${rankOrder}))::int`.as(
        "ranked_position",
      ),
    })
    .from(workItems)
    .innerJoin(itemTypes, eq(itemTypes.id, workItems.itemTypeId))
    .innerJoin(workflowStatuses, eq(workflowStatuses.id, workItems.statusId))
    .leftJoin(sprints, eq(sprints.id, workItems.sprintId))
    .where(and(shown, ...filters))
    .as("ranked");
  const visibleChildren = sql`(select a.item_id from ${itemAccess(user.id, { projectId: project.id })} a where a.permission = 'project.browse')`;
  const rows = await tx
    .select({
      id: workItems.id,
      number: workItems.number,
      summary: workItems.summary,
      section: ranked.section,
      position: ranked.position,
      statusId: workItems.statusId,
      statusName: workflowStatuses.name,
      statusCategory: workflowStatuses.category,
      typeName: itemTypes.name,
      typeIcon: itemTypes.icon,
      priorityName: priorities.name,
      priorityRank: priorities.rank,
      assigneeId: workItems.assigneeUserId,
      assigneeName: assignee.name,
      estimate: workItems.estimate,
      dueDate: workItems.dueDate,
      parentNumber: parent.number,
      parentId: workItems.parentId,
      epicId: epicIdOf(),
      subtasks: sql<number>`(select count(*) from work_items c where c.parent_id = ${workItems.id} and c.id in ${visibleChildren})::int`,
      hasLabels: sql<boolean>`exists (select 1 from work_item_labels l where l.item_id = ${workItems.id})`,
      hasDescription: sql<boolean>`${workItems.description} is not null`,
    })
    .from(ranked)
    .innerJoin(workItems, eq(workItems.id, ranked.itemId))
    .innerJoin(itemTypes, eq(itemTypes.id, workItems.itemTypeId))
    .innerJoin(workflowStatuses, eq(workflowStatuses.id, workItems.statusId))
    .innerJoin(priorities, eq(priorities.id, workItems.priorityId))
    .leftJoin(assignee, eq(assignee.id, workItems.assigneeUserId))
    .leftJoin(parent, eq(parent.id, workItems.parentId))
    .where(
      and(
        sql`${ranked.position} <= case when ${ranked.section} = ${BACKLOG_SECTION} then ${view.rows}::int else ${MAX_SPRINT_ITEMS}::int end`,
        onlyItemId ? eq(workItems.id, onlyItemId) : undefined,
      ),
    )
    .orderBy(asc(ranked.section), asc(ranked.position));
  // Epics on rows, and the epics panel: open epics the reader can view (Phase 9 D19).
  const epicOfRow = await epicsById(
    tx,
    user.id,
    project.id,
    project.key,
    rows.flatMap((row) => (row.epicId ? [row.epicId] : [])),
  );
  const openEpics = onlyItemId ? [] : (await listEpicChoices(tx, user.id, project.id)).filter((epic) => !epic.done);
  const panelProgress = await progressOfEpics(tx, user.id, project.id, openEpics.map((epic) => epic.id));
  // Kanban: the column after the backlog, where "Move to the board" takes an item (D17).
  const workflow = kind === "kanban" ? await loadWorkflow(tx, project.id) : null;
  // What the "Create" line offers (D13): types that can be rows, and the usual priority.
  const create =
    permissions.has("items.create") && !onlyItemId
      ? {
          types: await tx
            .select({
              id: itemTypes.id,
              name: itemTypes.name,
              icon: itemTypes.icon,
              // A type with required custom fields is made in the full form (Phase 10 D15).
              hasRequired: sql<boolean>`exists (
                select 1 from project_item_type_fields p
                join custom_fields f on f.id = p.field_id
                where p.project_id = ${project.id} and p.item_type_id = ${itemTypes.id}
                  and p.required and f.retired_at is null and f.type <> 'checkbox'
              )`,
            })
            .from(projectItemTypes)
            .innerJoin(itemTypes, eq(itemTypes.id, projectItemTypes.itemTypeId))
            .where(
              and(
                eq(projectItemTypes.projectId, project.id),
                eq(itemTypes.level, "standard"),
                sql`${itemTypes.level} <> 'epic'`,
              ),
            )
            .orderBy(...typeOrder),
          priorityId:
            (
              await tx
                .select({ id: priorities.id })
                .from(priorities)
                .where(eq(priorities.organizationId, project.organizationId))
                .orderBy(desc(sql`${priorities.name} = ${DEFAULT_PRIORITY}`), asc(priorities.rank))
                .limit(1)
            )[0]?.id ?? null,
        }
      : null;
  return {
    project: {
      id: project.id,
      key: project.key,
      name: project.name,
      color: project.color,
      estimateUnit: project.estimateUnit,
    },
    kind,
    permissions: PROJECT_PERMISSIONS.filter((permission) => permissions.has(permission)),
    viewerId: user.id,
    sprints: sprintRows.map((sprint) => ({
      id: sprint.id,
      name: sprint.name,
      goal: sprint.goal,
      state: sprint.state,
      startDate: sprint.startDate,
      endDate: sprint.endDate,
      version: sprint.version,
      totals: totalsFor(sprint.id),
    })),
    backlog: { totals: totalsFor(BACKLOG_SECTION) },
    /** Saved filters on this backlog (Phase 14 D22); an `error` marks one that can't run. */
    quickFilters,
    rows: rows.map((row) => ({
      id: row.id,
      key: formatItemKey(project.key, row.number),
      summary: row.summary,
      section: row.section,
      position: row.position,
      statusId: row.statusId,
      statusName: row.statusName,
      statusCategory: row.statusCategory,
      typeName: row.typeName,
      typeIcon: row.typeIcon,
      priorityName: row.priorityName,
      priorityRank: row.priorityRank,
      assigneeId: row.assigneeId,
      assigneeName: row.assigneeName,
      estimate: row.estimate,
      dueDate: row.dueDate,
      // A subtask's item; a standard item's parent is its epic, shown as the epic instead.
      parentKey:
        row.parentNumber === null || row.parentId === row.epicId
          ? null
          : formatItemKey(project.key, row.parentNumber),
      epic: (() => {
        const epic = row.epicId ? epicOfRow.get(row.epicId) : undefined;
        return epic ? { id: epic.id, key: epic.key, summary: epic.summary } : null;
      })(),
      subtasks: row.subtasks,
      hasLabels: row.hasLabels,
      hasDescription: row.hasDescription,
    })),
    rowsPerBacklog: view.rows,
    epics: openEpics.map((epic) => ({
      ...epic,
      number: Number(epic.key.slice(epic.key.lastIndexOf("-") + 1)),
      progress: progressOf(panelProgress, epic.id),
    })),
    create,
    /** For completing the active sprint from the backlog (D6). */
    active:
      kind === "scrum" && !onlyItemId && sprintRows[0]?.state === "active"
        ? await sprintSummary(tx, user.id, project.id, sprintRows[0])
        : null,
    kanban:
      kind === "kanban" && workflow && column
        ? {
            columnName: column.name,
            next: column.next,
            statuses: workflow.statuses
              .filter((status) => !status.removed)
              .map(({ id, name, category, position }) => ({ id, name, category, position })),
            transitions: workflow.transitions.map(({ id, fromStatusId, toStatusId, name, permission, requiredFields }) => ({
              id,
              fromStatusId,
              toStatusId,
              name,
              permission,
              requiredFields,
            })),
          }
        : null,
  };
}

/** A backlog for anyone who can browse its project (5.1, D8). */
export async function getBacklog(
  database: Database,
  actor: Actor | null,
  input: { projectKey: string; view: BacklogView },
) {
  return withTransaction(database, async (tx) =>
    readBacklog(tx, await backlogContext(tx, actor, input.projectKey), input.view),
  );
}

export type BacklogData = Awaited<ReturnType<typeof getBacklog>>;
export type BacklogRow = BacklogData["rows"][number];

/**
 * One backlog row, read again after a live update (D23), with every section's totals. The row is
 * null when it isn't in the backlog for this reader: hidden, missing and filtered out alike.
 */
export async function getBacklogRow(
  database: Database,
  actor: Actor | null,
  input: { projectKey: string; itemId: string; view: BacklogView },
) {
  return withTransaction(database, async (tx) => {
    const backlog = await readBacklog(tx, await backlogContext(tx, actor, input.projectKey), input.view, input.itemId);
    return {
      row: backlog.rows[0] ?? null,
      sprints: backlog.sprints.map(({ id, totals }) => ({ id, totals })),
      backlog: backlog.backlog,
    };
  });
}
