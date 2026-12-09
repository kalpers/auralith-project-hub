import { and, asc, desc, eq, isNull, sql, type SQL } from "drizzle-orm";

import type { Database } from "@/db";
import { itemWatches, priorities, projects, recentViews, workflowStatuses, workItems } from "@/db/schema";
import { withTransaction, type Transaction } from "@/infrastructure/transactions/with-transaction";
import { assignedToMe } from "@/modules/dashboards/gadgets";
import { requireUser, type Actor, type AuthorizedUser } from "@/modules/permissions/authorize";
import { itemFilter } from "@/modules/permissions/item-access";
import { projectFilter } from "@/modules/permissions/project-access";
import type { ProjectColor } from "@/modules/permissions/project-permissions";
import { formatItemKey } from "@/modules/work-items/item-rules";

import { HOME_ROWS, orderMyProjects } from "./home-rules";

/**
 * "Your work" (15.1, Phase 17 D1 to D8): five lists for the signed-in person. Every list uses their
 * access now (C3), so an item restricted since they last saw it is simply absent.
 */

export type HomeItem = {
  id: string;
  key: string;
  summary: string;
  statusName: string;
  statusCategory: "todo" | "in_progress" | "done";
  priorityName: string;
  dueDate: string | null;
};
export type HomeList = { total: number; href: string; rows: HomeItem[] };

const searchHref = (text: string) => `/search?q=${encodeURIComponent(text)}`;

/** Rows and the viewable total for a condition on items (already limited to what the viewer can view). */
async function itemList(tx: Transaction, where: SQL, order: SQL[], href: string, from?: "watches"): Promise<HomeList> {
  const countQuery = tx
    .select({ total: sql<number>`count(*)::int` })
    .from(workItems)
    .innerJoin(workflowStatuses, eq(workflowStatuses.id, workItems.statusId))
    .$dynamic();
  const [{ total }] = await (from === "watches"
    ? countQuery.innerJoin(itemWatches, eq(itemWatches.itemId, workItems.id))
    : countQuery
  ).where(where);
  const rowsQuery = tx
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
    .$dynamic();
  const rows = await (from === "watches"
    ? rowsQuery.innerJoin(itemWatches, eq(itemWatches.itemId, workItems.id))
    : rowsQuery
  )
    .where(where)
    .orderBy(...order, asc(workItems.id))
    .limit(HOME_ROWS);
  return {
    total,
    href,
    rows: rows.map((row) => ({
      id: row.id,
      key: formatItemKey(row.projectKey, row.number),
      summary: row.summary,
      statusName: row.statusName,
      statusCategory: row.statusCategory as HomeItem["statusCategory"],
      priorityName: row.priorityName,
      dueDate: row.dueDate,
    })),
  };
}

async function recentItems(tx: Transaction, viewer: AuthorizedUser): Promise<HomeItem[]> {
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
    .from(recentViews)
    .innerJoin(workItems, eq(workItems.id, recentViews.targetId))
    .innerJoin(projects, eq(projects.id, workItems.projectId))
    .innerJoin(workflowStatuses, eq(workflowStatuses.id, workItems.statusId))
    .innerJoin(priorities, eq(priorities.id, workItems.priorityId))
    .where(
      and(
        eq(recentViews.userId, viewer.id),
        eq(recentViews.kind, "item"),
        itemFilter(viewer.id, "project.browse"),
      ),
    )
    .orderBy(desc(recentViews.viewedAt), asc(recentViews.id))
    .limit(HOME_ROWS);
  return rows.map((row) => ({
    id: row.id,
    key: formatItemKey(row.projectKey, row.number),
    summary: row.summary,
    statusName: row.statusName,
    statusCategory: row.statusCategory as HomeItem["statusCategory"],
    priorityName: row.priorityName,
    dueDate: row.dueDate,
  }));
}

export type HomeProject = {
  id: string;
  key: string;
  name: string;
  color: ProjectColor;
  hasBoard: boolean;
  hasBacklog: boolean;
};

async function myProjects(tx: Transaction, viewer: AuthorizedUser): Promise<HomeProject[]> {
  const browsable = await tx
    .select({ id: projects.id, key: projects.key, name: projects.name, color: projects.color, template: projects.template })
    .from(projects)
    .where(
      and(
        eq(projects.organizationId, viewer.organizationId),
        projectFilter(viewer.id, "project.browse"),
        // Archived projects are left out (Phase 17 D6, Phase 18 D3).
        isNull(projects.archivedAt),
      ),
    );
  const recent = await tx
    .select({ id: recentViews.targetId })
    .from(recentViews)
    .where(and(eq(recentViews.userId, viewer.id), eq(recentViews.kind, "project")))
    .orderBy(desc(recentViews.viewedAt), asc(recentViews.id));
  return orderMyProjects(browsable, recent.map((row) => row.id)).map((project) => ({
    id: project.id,
    key: project.key,
    name: project.name,
    color: project.color as ProjectColor,
    hasBoard: project.template !== "basic",
    hasBacklog: project.template === "scrum",
  }));
}

export async function getHome(database: Database, actor: Actor | null) {
  return withTransaction(database, async (tx) => {
    const viewer = await requireUser(tx, actor);
    const visible = itemFilter(viewer.id, "project.browse");
    const reported = await itemList(
      tx,
      and(eq(workItems.organizationId, viewer.organizationId), eq(workItems.reporterUserId, viewer.id), visible)!,
      [desc(workItems.createdAt)],
      searchHref("reporter = me order by created desc"),
    );
    const watched = await itemList(
      tx,
      and(
        eq(workItems.organizationId, viewer.organizationId),
        eq(itemWatches.userId, viewer.id),
        eq(itemWatches.state, "watching"),
        visible,
      )!,
      [desc(workItems.updatedAt)],
      searchHref("watcher = me order by updated desc"),
      "watches",
    );
    return {
      generatedAt: new Date(),
      assigned: await assignedToMe(tx, viewer),
      reported,
      watched,
      recent: await recentItems(tx, viewer),
      projects: await myProjects(tx, viewer),
    };
  });
}
