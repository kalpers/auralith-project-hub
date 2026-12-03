import { and, asc, eq, inArray, sql, type SQL } from "drizzle-orm";

import type { Database } from "@/db";
import { itemTypes, projects, workflowStatuses, workItems } from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import { withTransaction, type Transaction } from "@/infrastructure/transactions/with-transaction";
import type { Actor } from "@/modules/permissions/authorize";
import {
  holdsOnItem,
  itemAccess,
  requireItemPermission,
  type ItemRef,
} from "@/modules/permissions/item-access";
import { announceItemChange } from "@/modules/live-updates/live-events";

import { writeHistory } from "./history";
import { formatItemKey, mayHaveParent, NO_PROGRESS, type Progress } from "./item-rules";

/**
 * Epics and their children (6.1, 6.2, Phase 9 D1 to D6). An item's epic is its `parent_id` for a
 * standard item, and its parent's for a subtask. Everything here shows only items the reader can view.
 */

/** The items a user can view in a project, as a subquery for `in`. */
export function visibleInProject(userId: string, projectId: string): SQL {
  return sql`(select a.item_id from ${itemAccess(userId, { projectId })} a where a.permission = 'project.browse')`;
}

/**
 * The epic of the item in the `work_items` row, given its type's level: its parent for a standard
 * item, its parent's parent for a subtask, none for an epic. Not yet checked for visibility.
 */
export function epicIdOf(level: SQL | typeof itemTypes.level = itemTypes.level): SQL<string | null> {
  return sql<string | null>`case
    when ${level} = 'standard' then ${workItems.parentId}
    when ${level} = 'subtask' then (select p.parent_id from work_items p where p.id = ${workItems.parentId})
  end`;
}

/** Progress per epic over its visible standard children (6.2, D5). Subtasks aren't counted. */
export async function progressOfEpics(
  tx: Transaction,
  userId: string,
  projectId: string,
  epicIds: readonly string[],
): Promise<Map<string, Progress>> {
  if (epicIds.length === 0) return new Map();
  const done = sql`${workflowStatuses.category} = 'done'`;
  const rows = await tx
    .select({
      epicId: sql<string>`${workItems.parentId}`,
      items: sql<number>`count(*)::int`,
      done: sql<number>`(count(*) filter (where ${done}))::int`,
      estimate: sql<string | null>`sum(${workItems.estimate})`,
      doneEstimate: sql<string | null>`sum(${workItems.estimate}) filter (where ${done})`,
      unestimated: sql<number>`(count(*) filter (where ${workItems.estimate} is null))::int`,
    })
    .from(workItems)
    .innerJoin(itemTypes, eq(itemTypes.id, workItems.itemTypeId))
    .innerJoin(workflowStatuses, eq(workflowStatuses.id, workItems.statusId))
    .where(
      and(
        eq(workItems.projectId, projectId),
        inArray(workItems.parentId, [...epicIds]),
        eq(itemTypes.level, "standard"),
        sql`${workItems.id} in ${visibleInProject(userId, projectId)}`,
      ),
    )
    .groupBy(workItems.parentId);
  return new Map(
    rows.map((row) => [
      row.epicId,
      {
        items: row.items,
        done: row.done,
        estimate: Number(row.estimate ?? 0),
        doneEstimate: Number(row.doneEstimate ?? 0),
        unestimated: row.unestimated,
      },
    ]),
  );
}

export function progressOf(map: Map<string, Progress>, epicId: string): Progress {
  return map.get(epicId) ?? NO_PROGRESS;
}

/** The project's epics a reader can view, by rank, for pickers: open ones first, at most 200. */
export async function listEpicChoices(tx: Transaction, userId: string, projectId: string) {
  const rows = await tx
    .select({
      id: workItems.id,
      number: workItems.number,
      summary: workItems.summary,
      done: sql<boolean>`${workflowStatuses.category} = 'done'`,
      projectKey: projects.key,
    })
    .from(workItems)
    .innerJoin(itemTypes, eq(itemTypes.id, workItems.itemTypeId))
    .innerJoin(workflowStatuses, eq(workflowStatuses.id, workItems.statusId))
    .innerJoin(projects, eq(projects.id, workItems.projectId))
    .where(
      and(
        eq(workItems.projectId, projectId),
        eq(itemTypes.level, "epic"),
        sql`${workItems.id} in ${visibleInProject(userId, projectId)}`,
      ),
    )
    .orderBy(sql`${workflowStatuses.category} = 'done'`, sql`${workItems.rank} collate "C"`)
    .limit(200);
  return rows.map((row) => ({
    id: row.id,
    key: formatItemKey(row.projectKey, row.number),
    summary: row.summary,
    done: row.done,
  }));
}

/** Keys and summaries of the items among `ids` that a user can view, in any project. */
export async function visibleItems(tx: Transaction, userId: string, ids: readonly string[]) {
  const wanted = [...new Set(ids)];
  if (wanted.length === 0) return new Map<string, { key: string; summary: string }>();
  const rows = await tx
    .select({ id: workItems.id, number: workItems.number, summary: workItems.summary, projectKey: projects.key })
    .from(workItems)
    .innerJoin(projects, eq(projects.id, workItems.projectId))
    .where(
      and(
        inArray(workItems.id, wanted),
        holdsOnItem(sql`${userId}::uuid`, sql`${workItems.id}`, "project.browse"),
      ),
    );
  return new Map(
    rows.map((row) => [row.id, { key: formatItemKey(row.projectKey, row.number), summary: row.summary }]),
  );
}

export type EpicSaveResult =
  | { outcome: "saved" }
  | { outcome: "conflict"; current: string | null };

/**
 * Sets, changes or clears a standard item's epic (D3): "edit items" on the item, and the epic must be
 * one the person can view, in the same project. The browser sends the epic it showed; a hidden epic
 * shows as none, so it is compared as none and its ID never comes back (C3). History records both
 * IDs as `parent`.
 */
export async function setItemEpic(
  database: Database,
  actor: Actor | null,
  input: { itemId: string; shownEpicId: string | null; epicId: string | null },
): Promise<EpicSaveResult> {
  return withTransaction(database, async (tx) => {
    const { user, item, project, level } = await requireItemPermission(
      tx,
      actor,
      { id: input.itemId },
      "items.edit",
      { lock: true },
    );
    if (level !== "standard") throw new AppError("validation_failed");
    const shownNow =
      item.parentId && (await visibleItems(tx, user.id, [item.parentId])).has(item.parentId) ? item.parentId : null;
    if (shownNow !== input.shownEpicId) return { outcome: "conflict", current: shownNow };
    // Checked before "no change", so naming a hidden epic is refused the same way whatever it holds.
    if (input.epicId) {
      const epic = await requireItemPermission(tx, actor, { id: input.epicId }, "project.browse");
      if (!mayHaveParent("standard", { level: epic.level, projectId: epic.project.id }, project.id)) {
        throw new AppError("validation_failed");
      }
    }
    if (input.epicId === item.parentId) return { outcome: "saved" };
    await tx
      .update(workItems)
      .set({ parentId: input.epicId, version: sql`${workItems.version} + 1`, updatedAt: sql`now()` })
      .where(eq(workItems.id, item.id));
    await writeHistory(tx, item, user.id, [{ field: "parent", from: item.parentId, to: input.epicId }]);
    // The item's own event, once for each epic, so both epics' open screens hear of it from readers
    // who can view the item (D21). Rechecked per reader on the item, never on the epic.
    for (const parentId of new Set([input.epicId, item.parentId])) {
      await announceItemChange(tx, { projectId: project.id, itemId: item.id, parentId, change: "updated" });
    }
    return { outcome: "saved" };
  });
}

/**
 * Adds an existing item to an epic from the epic's screen, by the item's key (D6): the same rule as
 * choosing the epic on the item (D3). An item in another epic the person can view moves from it; one
 * whose epic is hidden from them moves too, as choosing an epic on its screen would.
 */
export async function addChildToEpic(
  database: Database,
  actor: Actor | null,
  input: { epicId: string; child: ItemRef },
): Promise<{ key: string }> {
  return withTransaction(database, async (tx) => {
    const epic = await requireItemPermission(tx, actor, { id: input.epicId }, "project.browse");
    const child = await requireItemPermission(tx, actor, input.child, "items.edit", { lock: true });
    if (
      child.level !== "standard" ||
      !mayHaveParent("standard", { level: epic.level, projectId: epic.project.id }, child.project.id)
    ) {
      throw new AppError("validation_failed");
    }
    const key = formatItemKey(child.project.key, child.item.number);
    if (child.item.parentId === epic.item.id) return { key };
    await tx
      .update(workItems)
      .set({ parentId: epic.item.id, version: sql`${workItems.version} + 1`, updatedAt: sql`now()` })
      .where(eq(workItems.id, child.item.id));
    await writeHistory(tx, child.item, child.user.id, [
      { field: "parent", from: child.item.parentId, to: epic.item.id },
    ]);
    for (const parentId of new Set([epic.item.id, child.item.parentId])) {
      await announceItemChange(tx, {
        projectId: child.project.id,
        itemId: child.item.id,
        parentId,
        change: "updated",
      });
    }
    return { key };
  });
}

/** An epic's children the reader can view, by rank, the first `limit` (D6). */
export async function epicChildren(
  tx: Transaction,
  userId: string,
  projectId: string,
  epicId: string,
  limit: number,
) {
  const where = and(
    eq(workItems.parentId, epicId),
    eq(itemTypes.level, "standard"),
    sql`${workItems.id} in ${visibleInProject(userId, projectId)}`,
  );
  const [{ total }] = await tx
    .select({ total: sql<number>`count(*)::int` })
    .from(workItems)
    .innerJoin(itemTypes, eq(itemTypes.id, workItems.itemTypeId))
    .where(where);
  const rows = await tx
    .select({
      id: workItems.id,
      number: workItems.number,
      summary: workItems.summary,
      typeName: itemTypes.name,
      typeIcon: itemTypes.icon,
      statusName: workflowStatuses.name,
      statusCategory: workflowStatuses.category,
      assigneeUserId: workItems.assigneeUserId,
      estimate: workItems.estimate,
    })
    .from(workItems)
    .innerJoin(itemTypes, eq(itemTypes.id, workItems.itemTypeId))
    .innerJoin(workflowStatuses, eq(workflowStatuses.id, workItems.statusId))
    .where(where)
    .orderBy(asc(sql`${workItems.rank} collate "C"`))
    .limit(limit);
  return { total, rows };
}

/** Epics of a project's items, for the board's and backlog's lanes and chips (D18, D19). */
export async function epicsById(
  tx: Transaction,
  userId: string,
  projectId: string,
  projectKey: string,
  epicIds: readonly string[],
) {
  const wanted = [...new Set(epicIds)];
  if (wanted.length === 0) return new Map<string, { id: string; key: string; summary: string; rank: string; progress: Progress }>();
  const rows = await tx
    .select({ id: workItems.id, number: workItems.number, summary: workItems.summary, rank: workItems.rank })
    .from(workItems)
    .where(
      and(
        inArray(workItems.id, wanted),
        eq(workItems.projectId, projectId),
        sql`${workItems.id} in ${visibleInProject(userId, projectId)}`,
      ),
    );
  const progress = await progressOfEpics(tx, userId, projectId, rows.map((row) => row.id));
  return new Map(
    rows.map((row) => [
      row.id,
      {
        id: row.id,
        key: formatItemKey(projectKey, row.number),
        summary: row.summary,
        rank: row.rank,
        progress: progressOf(progress, row.id),
      },
    ]),
  );
}
