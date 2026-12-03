import { and, eq, or, sql, type SQL } from "drizzle-orm";

import type { Database } from "@/db";
import { itemTypes, workflowStatuses, workItemLinks, linkTypes, workItems } from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import { withTransaction, type Transaction } from "@/infrastructure/transactions/with-transaction";
import type { Actor } from "@/modules/permissions/authorize";
import { holdsOnItem, requireItemPermission } from "@/modules/permissions/item-access";
import { requireProjectPermission, type AuthorizedProject } from "@/modules/permissions/project-access";
import { announceItemChange } from "@/modules/live-updates/live-events";

import { progressOf, progressOfEpics, visibleInProject } from "./hierarchy";
import { writeHistory, type HistoryEntry } from "./history";
import { CHILD_PAGE, datesInOrder, formatItemKey, normalizeDueDate, type Progress } from "./item-rules";
import { blockingLinks } from "./links";
import { MAX_TIMELINE_EPICS, type TimelineView } from "./timeline-rules";

/**
 * A project's timeline (6.3, 6.4, Phase 9 D13 to D16): its epics the reader can view, by rank, the
 * visible children of the expanded ones, and "blocks" links between rows on it.
 */

const rowColumns = {
  id: workItems.id,
  number: workItems.number,
  summary: workItems.summary,
  parentId: workItems.parentId,
  startDate: workItems.startDate,
  dueDate: workItems.dueDate,
  typeName: itemTypes.name,
  typeIcon: itemTypes.icon,
  level: itemTypes.level,
  statusName: workflowStatuses.name,
  statusCategory: workflowStatuses.category,
};

type RowData = {
  id: string;
  number: number;
  summary: string;
  parentId: string | null;
  startDate: string | null;
  dueDate: string | null;
  typeName: string;
  typeIcon: (typeof itemTypes.$inferSelect)["icon"];
  level: (typeof itemTypes.$inferSelect)["level"];
  statusName: string;
  statusCategory: (typeof workflowStatuses.$inferSelect)["category"];
};

export type TimelineRow = Omit<RowData, "number" | "level"> & {
  key: string;
  level: "epic" | "standard";
  /** The epic a child row sits under. */
  epicId: string | null;
  progress: Progress | null;
  /** An epic's visible children, shown or not. */
  children: number | null;
};

async function selectRows(tx: Transaction, where: SQL | undefined, limit: number): Promise<RowData[]> {
  return tx
    .select(rowColumns)
    .from(workItems)
    .innerJoin(itemTypes, eq(itemTypes.id, workItems.itemTypeId))
    .innerJoin(workflowStatuses, eq(workflowStatuses.id, workItems.statusId))
    .where(where)
    .orderBy(sql`${workItems.rank} collate "C"`)
    .limit(limit);
}

type Scope = { onlyItemId?: string };

/**
 * The rows: epics (Done ones only when asked), then under each expanded one its children. With
 * `onlyItemId`, the same read limited to that item and the epic over it, for a live update.
 */
async function readRows(tx: Transaction, context: AuthorizedProject, view: TimelineView, scope: Scope) {
  const { user, project } = context;
  const visible = sql`${workItems.id} in ${visibleInProject(user.id, project.id)}`;
  const only = scope.onlyItemId
    ? or(
        eq(workItems.id, scope.onlyItemId),
        sql`${workItems.id} = (select c.parent_id from work_items c where c.id = ${scope.onlyItemId})`,
      )
    : undefined;
  const epicsWhere = and(
    eq(workItems.projectId, project.id),
    eq(itemTypes.level, "epic"),
    visible,
    view.showDone ? undefined : sql`${workflowStatuses.category} <> 'done'`,
    only,
  );
  const epics = await selectRows(tx, epicsWhere, MAX_TIMELINE_EPICS + 1);
  const more = !scope.onlyItemId && epics.length > MAX_TIMELINE_EPICS;
  const shownEpics = epics.slice(0, MAX_TIMELINE_EPICS);
  const epicIds = shownEpics.map((epic) => epic.id);
  const progress = await progressOfEpics(tx, user.id, project.id, epicIds);

  const openIds = shownEpics.filter((epic) => view.open.includes(epic.number)).map((epic) => epic.id);
  const children: RowData[] = [];
  for (const epicId of openIds) {
    children.push(
      ...(await selectRows(
        tx,
        and(
          eq(workItems.parentId, epicId),
          eq(itemTypes.level, "standard"),
          visible,
          scope.onlyItemId ? eq(workItems.id, scope.onlyItemId) : undefined,
        ),
        CHILD_PAGE,
      )),
    );
  }
  const toRow = (row: RowData, epicId: string | null): TimelineRow => {
    const { number, level, ...rest } = row;
    const epicProgress = level === "epic" ? progressOf(progress, row.id) : null;
    return {
      ...rest,
      key: formatItemKey(project.key, number),
      level: level === "epic" ? "epic" : "standard",
      epicId,
      progress: epicProgress,
      children: epicProgress ? epicProgress.items : null,
    };
  };
  return {
    more,
    epics: shownEpics.map((epic) => toRow(epic, null)),
    children: children.map((child) => toRow(child, child.parentId)),
  };
}

/** A timeline for anyone who can browse its project (D13, D14). */
export async function getTimeline(
  database: Database,
  actor: Actor | null,
  input: { projectKey: string; view: TimelineView },
) {
  return withTransaction(database, async (tx) => {
    const context = await requireProjectPermission(tx, actor, { key: input.projectKey }, "project.browse");
    const { project, permissions } = context;
    const { more, epics, children } = await readRows(tx, context, input.view, {});
    const ids = [...epics, ...children].map((row) => row.id);
    return {
      project: {
        id: project.id,
        key: project.key,
        name: project.name,
        color: project.color,
        template: project.template,
        estimateUnit: project.estimateUnit,
      },
      mayEdit: permissions.has("items.edit"),
      mayAdminister: permissions.has("project.administer"),
      mayCreate: permissions.has("items.create"),
      more,
      epics,
      children,
      // Both ends are rows here, so both are visible (D16).
      dependencies: await blockingLinks(tx, ids),
    };
  });
}

export type TimelineData = Awaited<ReturnType<typeof getTimeline>>;

/**
 * One item's timeline row, read again after a live update (D21): the row and its epic's (for
 * progress), and the "blocks" links touching it whose other end the reader can view. Both rows are
 * null when the item isn't on this reader's timeline: hidden, missing and filtered out alike.
 */
export async function getTimelineRow(
  database: Database,
  actor: Actor | null,
  input: { projectKey: string; view: TimelineView; itemId: string },
) {
  return withTransaction(database, async (tx) => {
    const context = await requireProjectPermission(tx, actor, { key: input.projectKey }, "project.browse");
    const { epics, children } = await readRows(tx, context, input.view, { onlyItemId: input.itemId });
    const row = [...epics, ...children].find((candidate) => candidate.id === input.itemId) ?? null;
    const epic = row?.epicId ? (epics.find((candidate) => candidate.id === row.epicId) ?? null) : null;
    const dependencies = row
      ? await tx
          .select({ from: workItemLinks.sourceItemId, to: workItemLinks.targetItemId })
          .from(workItemLinks)
          .innerJoin(linkTypes, eq(linkTypes.id, workItemLinks.linkTypeId))
          .where(
            and(
              eq(linkTypes.builtIn, "blocks"),
              or(eq(workItemLinks.sourceItemId, row.id), eq(workItemLinks.targetItemId, row.id)),
              holdsOnItem(
                sql`${context.user.id}::uuid`,
                sql`case when ${workItemLinks.sourceItemId} = ${row.id} then ${workItemLinks.targetItemId} else ${workItemLinks.sourceItemId} end`,
                "project.browse",
              ),
            ),
          )
      : [];
    return { row, epic, dependencies };
  });
}

export type DatesResult =
  | { outcome: "saved" }
  | { outcome: "conflict"; current: { startDate: string | null; dueDate: string | null } };

/**
 * Saves an item's start and due dates together, as a dragged bar or the dates dialog does (D15).
 * The browser sends both dates it showed; if either changed since, nothing is saved and both come
 * back (2.9). Each changed date gets a history row, in one change.
 */
export async function setItemDates(
  database: Database,
  actor: Actor | null,
  input: {
    itemId: string;
    shown: { startDate: string | null; dueDate: string | null };
    startDate: string | null;
    dueDate: string | null;
  },
): Promise<DatesResult> {
  return withTransaction(database, async (tx) => {
    const { user, item, project } = await requireItemPermission(tx, actor, { id: input.itemId }, "items.edit", {
      lock: true,
    });
    const current = { startDate: item.startDate, dueDate: item.dueDate };
    if (current.startDate !== input.shown.startDate || current.dueDate !== input.shown.dueDate) {
      return { outcome: "conflict", current };
    }
    const day = (value: string | null) => (value === null ? null : normalizeDueDate(value));
    const startDate = day(input.startDate);
    const dueDate = day(input.dueDate);
    if (
      (input.startDate !== null && !startDate) ||
      (input.dueDate !== null && !dueDate) ||
      !datesInOrder(startDate, dueDate)
    ) {
      throw new AppError("validation_failed");
    }
    const entries: HistoryEntry[] = [];
    if (startDate !== current.startDate) entries.push({ field: "startDate", from: current.startDate, to: startDate });
    if (dueDate !== current.dueDate) entries.push({ field: "dueDate", from: current.dueDate, to: dueDate });
    if (entries.length === 0) return { outcome: "saved" };
    await tx
      .update(workItems)
      .set({ startDate, dueDate, version: sql`${workItems.version} + 1`, updatedAt: sql`now()` })
      .where(eq(workItems.id, item.id));
    await writeHistory(tx, item, user.id, entries);
    await announceItemChange(tx, {
      projectId: project.id,
      itemId: item.id,
      parentId: item.parentId,
      change: "updated",
    });
    return { outcome: "saved" };
  });
}
