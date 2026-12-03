import { and, asc, count, eq, inArray, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import type { Database } from "@/db";
import {
  boardColumns,
  boardColumnStatuses,
  boards,
  itemTypes,
  priorities,
  users,
  workflows,
  workflowStatuses,
  workItems,
} from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import { withTransaction, type Transaction } from "@/infrastructure/transactions/with-transaction";
import { writeAuditEvent } from "@/modules/auditing/write-audit-event";
import { announceProjectChange } from "@/modules/live-updates/live-events";
import type { Actor } from "@/modules/permissions/authorize";
import { itemFilter } from "@/modules/permissions/item-access";
import { requireProjectPermission } from "@/modules/permissions/project-access";
import {
  PROJECT_PERMISSIONS,
  type ProjectTemplate,
} from "@/modules/permissions/project-permissions";
import { formatItemKey } from "@/modules/work-items/item-rules";
import type { WorkflowDefinition } from "@/modules/workflows/workflow-rules";
import { loadWorkflow } from "@/modules/workflows/workflows";

import {
  boardSettingsSchema,
  DEFAULT_HIDE_DONE_DAYS,
  freeColumnName,
  MAX_COLUMNS,
  newColumnPosition,
  normalizeColumnName,
  RECENT_HOURS,
  starterColumns,
  validateBoard,
  type BoardSettings,
  type QuickFilter,
} from "./board-rules";

type BoardRow = typeof boards.$inferSelect;
type ColumnRow = { id: string; name: string; position: number; limit: number | null; statusIds: string[] };

/** A board's columns, left to right, with the statuses each holds. */
async function loadColumns(tx: Transaction, boardId: string): Promise<ColumnRow[]> {
  const columns = await tx
    .select({
      id: boardColumns.id,
      name: boardColumns.name,
      position: boardColumns.position,
      limit: boardColumns.cardLimit,
    })
    .from(boardColumns)
    .where(eq(boardColumns.boardId, boardId))
    .orderBy(asc(boardColumns.position), asc(boardColumns.name));
  const placed = await tx
    .select({ columnId: boardColumnStatuses.columnId, statusId: boardColumnStatuses.statusId })
    .from(boardColumnStatuses)
    .where(eq(boardColumnStatuses.boardId, boardId));
  return columns.map((column) => ({
    ...column,
    statusIds: placed.filter((row) => row.columnId === column.id).map((row) => row.statusId),
  }));
}

async function insertColumn(
  tx: Transaction,
  board: Pick<BoardRow, "id" | "organizationId">,
  column: { name: string; position: number; limit: number | null; statusIds: string[] },
): Promise<string> {
  const [row] = await tx
    .insert(boardColumns)
    .values({
      organizationId: board.organizationId,
      boardId: board.id,
      name: column.name,
      position: column.position,
      cardLimit: column.limit,
    })
    .returning({ id: boardColumns.id });
  if (column.statusIds.length > 0) {
    await tx
      .insert(boardColumnStatuses)
      .values(column.statusIds.map((statusId) => ({ boardId: board.id, columnId: row.id, statusId })));
  }
  return row.id;
}

/**
 * Gives a new Scrum or Kanban project its board: one column per status, in workflow order (1.3, D2,
 * D3). Basic projects get none. Called by the command creating the project, after its workflow.
 */
export async function applyStarterBoard(
  tx: Transaction,
  project: { id: string; organizationId: string; template: ProjectTemplate },
): Promise<void> {
  if (project.template === "basic") return;
  const [board] = await tx
    .insert(boards)
    .values({
      organizationId: project.organizationId,
      projectId: project.id,
      kind: project.template,
      hideDoneAfterDays: project.template === "kanban" ? DEFAULT_HIDE_DONE_DAYS : null,
    })
    .returning();
  const { statuses } = await loadWorkflow(tx, project.id);
  for (const column of starterColumns(statuses.filter((status) => !status.removed))) {
    await insertColumn(tx, board, { ...column, limit: null });
  }
}

/**
 * Keeps the board in step with a workflow being published, in the publish's transaction (D4): a
 * removed status leaves its column, and a new status gets its own column after the last column
 * holding a status of the same category. A full board leaves it off, where settings show it.
 */
export async function syncBoardWithWorkflow(
  tx: Transaction,
  projectId: string,
  previousLiveIds: ReadonlySet<string>,
  published: WorkflowDefinition,
): Promise<void> {
  const [board] = await tx.select().from(boards).where(eq(boards.projectId, projectId)).for("update");
  if (!board) return;
  const liveIds = new Set(published.statuses.map((status) => status.id));
  const removed = [...previousLiveIds].filter((id) => !liveIds.has(id));
  if (removed.length > 0) {
    await tx
      .delete(boardColumnStatuses)
      .where(and(eq(boardColumnStatuses.boardId, board.id), inArray(boardColumnStatuses.statusId, removed)));
  }
  const added = published.statuses.filter((status) => !previousLiveIds.has(status.id));
  if (added.length > 0) {
    const category = new Map(published.statuses.map((status) => [status.id, status.category]));
    const columns: (Omit<ColumnRow, "id"> & { id: string | null })[] = await loadColumns(tx, board.id);
    for (const status of added) {
      if (columns.length >= MAX_COLUMNS) break;
      const at = newColumnPosition(
        columns.map((column) =>
          column.statusIds.flatMap((id) => (category.has(id) ? [category.get(id)!] : [])),
        ),
        status.category,
      );
      columns.splice(at, 0, {
        id: null,
        name: freeColumnName(status.name, columns.map((column) => column.name)),
        position: at,
        limit: null,
        statusIds: [status.id],
      });
    }
    for (const [position, column] of columns.entries()) {
      if (column.id === null) await insertColumn(tx, board, { ...column, position });
      else if (column.position !== position) {
        await tx.update(boardColumns).set({ position }).where(eq(boardColumns.id, column.id));
      }
    }
  }
  await tx
    .update(boards)
    .set({ version: sql`${boards.version} + 1` })
    .where(eq(boards.id, board.id));
}

async function requireBoard(tx: Transaction, projectId: string): Promise<BoardRow> {
  const [board] = await tx.select().from(boards).where(eq(boards.projectId, projectId));
  // Basic projects have no board (1.3); their board address is not found like any other.
  if (!board) throw new AppError("not_found");
  return board;
}

const assignee = alias(users, "assignee");
const parent = alias(workItems, "parent");

/**
 * A board for anyone who can browse its project (4.1 to 4.8): its columns, and as cards the items in
 * mapped statuses that the reader can view (`README.md` 6, D8). Epics aren't cards. Kanban boards
 * leave out Done items past the cutoff (4.7). Counts are of cards the reader can view, after the
 * cutoff and before quick filters (D18). Each column shows its first `cards` cards by rank.
 */
export async function getBoard(
  database: Database,
  actor: Actor | null,
  input: { projectKey: string; filters: QuickFilter[]; cards: number },
) {
  return withTransaction(database, async (tx) => {
    const { user, project, permissions } = await requireProjectPermission(
      tx,
      actor,
      { key: input.projectKey },
      "project.browse",
    );
    const board = await requireBoard(tx, project.id);
    const columns = await loadColumns(tx, board.id);
    const { statuses, transitions } = await loadWorkflow(tx, project.id);
    const live = statuses.filter((status) => !status.removed);

    const days = board.kind === "kanban" ? board.hideDoneAfterDays : null;
    const shown = and(
      eq(workItems.projectId, project.id),
      itemFilter(user.id, "project.browse", project.id),
      sql`${itemTypes.builtIn} is distinct from 'epic'`,
      days === null
        ? undefined
        : sql`not (${workflowStatuses.category} = 'done' and ${workItems.statusChangedAt} < now() - make_interval(days => ${days}::int))`,
    );
    const onBoard = and(
      eq(boardColumnStatuses.statusId, workItems.statusId),
      eq(boardColumnStatuses.boardId, board.id),
    );
    const counted = await tx
      .select({ columnId: boardColumnStatuses.columnId, total: count() })
      .from(workItems)
      .innerJoin(itemTypes, eq(itemTypes.id, workItems.itemTypeId))
      .innerJoin(workflowStatuses, eq(workflowStatuses.id, workItems.statusId))
      .innerJoin(boardColumnStatuses, onBoard)
      .where(shown)
      .groupBy(boardColumnStatuses.columnId);
    const totals = new Map(counted.map((row) => [row.columnId, row.total]));

    const filters: SQL[] = [];
    if (input.filters.includes("mine")) filters.push(eq(workItems.assigneeUserId, user.id));
    if (input.filters.includes("recent")) {
      filters.push(sql`${workItems.updatedAt} > now() - make_interval(hours => ${RECENT_HOURS}::int)`);
    }
    const ranked = tx
      .select({
        itemId: sql<string>`${workItems.id}`.as("ranked_item_id"),
        columnId: sql<string>`${boardColumnStatuses.columnId}`.as("ranked_column_id"),
        position: sql<number>`(row_number() over (partition by ${boardColumnStatuses.columnId} order by ${workItems.rank} collate "C"))::int`.as(
          "ranked_position",
        ),
        matching: sql<number>`(count(*) over (partition by ${boardColumnStatuses.columnId}))::int`.as(
          "ranked_matching",
        ),
      })
      .from(workItems)
      .innerJoin(itemTypes, eq(itemTypes.id, workItems.itemTypeId))
      .innerJoin(workflowStatuses, eq(workflowStatuses.id, workItems.statusId))
      .innerJoin(boardColumnStatuses, onBoard)
      .where(and(shown, ...filters))
      .as("ranked");
    const rows = await tx
      .select({
        id: workItems.id,
        number: workItems.number,
        summary: workItems.summary,
        statusId: workItems.statusId,
        columnId: ranked.columnId,
        matching: ranked.matching,
        typeName: itemTypes.name,
        typeIcon: itemTypes.icon,
        priorityId: priorities.id,
        priorityName: priorities.name,
        priorityRank: priorities.rank,
        assigneeId: workItems.assigneeUserId,
        assigneeName: assignee.name,
        dueDate: workItems.dueDate,
        parentNumber: parent.number,
        hasLabels: sql<boolean>`exists (select 1 from work_item_labels l where l.item_id = ${workItems.id})`,
        hasDescription: sql<boolean>`${workItems.description} is not null`,
      })
      .from(ranked)
      .innerJoin(workItems, eq(workItems.id, ranked.itemId))
      .innerJoin(itemTypes, eq(itemTypes.id, workItems.itemTypeId))
      .innerJoin(priorities, eq(priorities.id, workItems.priorityId))
      .leftJoin(assignee, eq(assignee.id, workItems.assigneeUserId))
      .leftJoin(parent, eq(parent.id, workItems.parentId))
      .where(sql`${ranked.position} <= ${input.cards}`)
      .orderBy(asc(ranked.columnId), asc(ranked.position));
    const matching = new Map(rows.map((row) => [row.columnId, row.matching]));

    const byId = new Map(live.map((status) => [status.id, status]));
    const placed = new Set(columns.flatMap((column) => column.statusIds));
    return {
      project: { id: project.id, key: project.key, name: project.name, color: project.color },
      permissions: PROJECT_PERMISSIONS.filter((permission) => permissions.has(permission)),
      viewerId: user.id,
      board: { kind: board.kind, hideDoneAfterDays: days },
      columns: columns.map((column) => ({
        id: column.id,
        name: column.name,
        limit: board.kind === "kanban" ? column.limit : null,
        count: totals.get(column.id) ?? 0,
        matching: matching.get(column.id) ?? 0,
        statuses: column.statusIds
          .flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []))
          .sort((a, b) => a.position - b.position)
          .map(({ id, name, category }) => ({ id, name, category })),
      })),
      cards: rows.map((row) => ({
        id: row.id,
        key: formatItemKey(project.key, row.number),
        summary: row.summary,
        statusId: row.statusId,
        columnId: row.columnId,
        typeName: row.typeName,
        typeIcon: row.typeIcon,
        priorityId: row.priorityId,
        priorityName: row.priorityName,
        priorityRank: row.priorityRank,
        assigneeId: row.assigneeId,
        assigneeName: row.assigneeName,
        dueDate: row.dueDate,
        parentKey: row.parentNumber === null ? null : formatItemKey(project.key, row.parentNumber),
        hasLabels: row.hasLabels,
        hasDescription: row.hasDescription,
      })),
      statuses: live.map(({ id, name, category, position }) => ({ id, name, category, position })),
      offBoard: live.filter((status) => !placed.has(status.id)).length,
      transitions: transitions.map(({ id, fromStatusId, toStatusId, name, permission, requiredFields }) => ({
        id,
        fromStatusId,
        toStatusId,
        name,
        permission,
        requiredFields,
      })),
      cardsPerColumn: input.cards,
    };
  });
}

export type BoardView = Awaited<ReturnType<typeof getBoard>>;
export type BoardCard = BoardView["cards"][number];

/**
 * A board's settings, for people who administer the project (D5, D6): its columns, every live
 * status, and how many items the administrator can view in statuses left off the board.
 */
export async function getBoardSettings(
  database: Database,
  actor: Actor | null,
  input: { projectKey: string },
) {
  return withTransaction(database, async (tx) => {
    const { user, project } = await requireProjectPermission(
      tx,
      actor,
      { key: input.projectKey },
      "project.administer",
    );
    const board = await requireBoard(tx, project.id);
    const columns = await loadColumns(tx, board.id);
    const { statuses } = await loadWorkflow(tx, project.id);
    const live = statuses.filter((status) => !status.removed);
    const placed = new Set(columns.flatMap((column) => column.statusIds));
    const off = live.filter((status) => !placed.has(status.id)).map((status) => status.id);
    const counts =
      off.length === 0
        ? []
        : await tx
            .select({ statusId: workItems.statusId, total: count() })
            .from(workItems)
            .where(
              and(
                eq(workItems.projectId, project.id),
                inArray(workItems.statusId, off),
                itemFilter(user.id, "project.browse", project.id),
              ),
            )
            .groupBy(workItems.statusId);
    return {
      project: { id: project.id, key: project.key, name: project.name, color: project.color },
      board: {
        kind: board.kind,
        hideDoneAfterDays: board.hideDoneAfterDays,
        version: board.version,
      },
      columns: columns.map(({ id, name, limit, statusIds }) => ({ id, name, limit, statusIds })),
      statuses: live.map(({ id, name, category }) => ({ id, name, category })),
      offBoardItems: counts.reduce((total, row) => total + row.total, 0),
    };
  });
}

/**
 * Saves a board's columns, the statuses in each, Kanban limits and the Done cutoff (D5 to D7). The
 * board's version stops two administrators overwriting each other. Audited with counts only; open
 * boards refresh.
 */
export async function saveBoardSettings(
  database: Database,
  actor: Actor | null,
  input: { projectId: string; expectedVersion: number; settings: unknown },
): Promise<{ version: number }> {
  return withTransaction(database, async (tx) => {
    const { user, project } = await requireProjectPermission(
      tx,
      actor,
      { id: input.projectId },
      "project.administer",
    );
    // The workflow first, then the board, in the order publishing takes them.
    await tx.select({ id: workflows.id }).from(workflows).where(eq(workflows.projectId, project.id)).for("key share");
    const [board] = await tx.select().from(boards).where(eq(boards.projectId, project.id)).for("update");
    if (!board) throw new AppError("not_found");
    if (board.version !== input.expectedVersion) throw new AppError("conflict");
    const parsed = boardSettingsSchema.safeParse(input.settings);
    if (!parsed.success) throw new AppError("validation_failed");
    const settings: BoardSettings = parsed.data;
    const { statuses } = await loadWorkflow(tx, project.id);
    const live = statuses.filter((status) => !status.removed);
    if (validateBoard(settings, board.kind, live.map((status) => status.id)).length > 0) {
      throw new AppError("validation_failed");
    }

    const existing = await loadColumns(tx, board.id);
    const existingIds = new Set(existing.map((column) => column.id));
    const kept = settings.columns.filter((column) => existingIds.has(column.id));
    const keptIds = new Set(kept.map((column) => column.id));
    const removed = existing.filter((column) => !keptIds.has(column.id)).map((column) => column.id);

    await tx.delete(boardColumnStatuses).where(eq(boardColumnStatuses.boardId, board.id));
    if (removed.length > 0) await tx.delete(boardColumns).where(inArray(boardColumns.id, removed));
    // Names are unique on the board, so a swap of two names goes through names no column has first.
    if (kept.length > 0) {
      await tx
        .update(boardColumns)
        .set({ name: sql`${boardColumns.id}::text` })
        .where(inArray(boardColumns.id, [...keptIds]));
    }
    for (const [position, column] of settings.columns.entries()) {
      const name = normalizeColumnName(column.name)!;
      if (keptIds.has(column.id)) {
        await tx
          .update(boardColumns)
          .set({ name, position, cardLimit: column.limit })
          .where(eq(boardColumns.id, column.id));
        if (column.statusIds.length > 0) {
          await tx.insert(boardColumnStatuses).values(
            column.statusIds.map((statusId) => ({ boardId: board.id, columnId: column.id, statusId })),
          );
        }
      } else {
        await insertColumn(tx, board, { name, position, limit: column.limit, statusIds: column.statusIds });
      }
    }
    const [saved] = await tx
      .update(boards)
      .set({ hideDoneAfterDays: settings.hideDoneAfterDays, version: sql`${boards.version} + 1` })
      .where(eq(boards.id, board.id))
      .returning({ version: boards.version });

    const placed = new Set(settings.columns.flatMap((column) => column.statusIds));
    await writeAuditEvent(tx, {
      organizationId: project.organizationId,
      event: "boards.updated",
      actor: { type: "user", userId: user.id },
      target: { type: "project", id: project.id },
      sbuId: project.sbuId,
      requestId: actor?.requestId,
      details: {
        columnsAdded: settings.columns.length - kept.length,
        columnsRemoved: removed.length,
        columnsKept: kept.length,
        statusesOffBoard: live.filter((status) => !placed.has(status.id)).length,
      },
    });
    await announceProjectChange(tx, { projectId: project.id, change: "board" });
    return saved;
  });
}
