import { and, eq, sql, type SQL } from "drizzle-orm";

import { itemKeyHistory, itemTypes, projectKeyHistory, projects, workItems } from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import type { Transaction } from "@/infrastructure/transactions/with-transaction";

import { requireUser, type Actor, type AuthorizedUser } from "./authorize";
import { inGroup, projectAccess } from "./project-access";
import type { ProjectPermission } from "./project-permissions";

/** Where item access is worked out. A smaller scope does less work, never gives another answer. */
export type ItemScope = { projectId: string | SQL } | { itemId: string | SQL } | undefined;

/**
 * Items in the trash are not items for any reader (2.10, Phase 18 D18): every read path uses this
 * definition, so they vanish from lists, boards, search, counts, reports and live events at once,
 * and answer like missing ones. The trash screen asks for them with `trashed`.
 */
export type ItemAccessOptions = { trashed?: boolean };

const asUser = (userId: string | SQL): SQL =>
  typeof userId === "string" ? sql`${userId}::uuid` : userId;

/** An item as SQL: its ID, its parent's ID and whether it is a subtask. */
type ItemColumns = { id: SQL; parentId: SQL; isSubtask: SQL };

/**
 * Whether a restriction excludes a user from an item. A subtask follows its parent's restriction
 * and has none of its own (12.5, D21).
 */
function excluded(userId: SQL, item: ItemColumns): SQL {
  return sql`exists (
    select 1 from work_item_restrictions r
    where r.item_id = case when ${item.isSubtask} then ${item.parentId} else ${item.id} end
      and not exists (
        select 1 from work_item_restriction_members m
        where m.item_id = r.item_id and (
          m.user_id = ${userId}
          or (m.group_id is not null and ${inGroup(sql`m.group_id`, userId)})
        )
      )
  )`;
}

/**
 * Every (item_id, project_id, permission) a user has on work items: their project permissions on
 * the item's project, unless a restriction leaves them out, which removes every permission (12.5,
 * `README.md` 6). The only definition of item access: single checks, lists and live updates use it.
 */
export function itemAccess(userId: string | SQL, scope?: ItemScope, options: ItemAccessOptions = {}): SQL {
  const user = asUser(userId);
  const where =
    scope === undefined
      ? sql`true`
      : "itemId" in scope
        ? sql`i.id = ${scope.itemId}`
        : sql`i.project_id = ${scope.projectId}`;
  const projectScope =
    scope === undefined
      ? undefined
      : "itemId" in scope
        ? sql`(select w.project_id from work_items w where w.id = ${scope.itemId})`
        : scope.projectId;
  return sql`(
    select i.id as item_id, i.project_id, a.permission
    from work_items i
    join item_types t on t.id = i.item_type_id
    join ${projectAccess(user, projectScope)} a on a.project_id = i.project_id
    where ${where} and ${options.trashed ? sql`i.deleted_at is not null` : sql`i.deleted_at is null`}
      and not ${excluded(user, { id: sql`i.id`, parentId: sql`i.parent_id`, isSubtask: sql`t.level = 'subtask'` })}
  )`;
}

/**
 * A filter for queries on work items, with the same answer as `itemAccess`. It is checked row by
 * row: the projects the user holds the permission on are worked out once, then each row is checked
 * against them and its restriction. Building the whole viewable set first cost about half a second
 * per query on 100,000 items (Phase 21 load run).
 */
export function itemFilter(userId: string, permission: ProjectPermission, projectId?: string): SQL {
  const user = asUser(userId);
  const item: ItemColumns = {
    id: sql`${workItems.id}`,
    parentId: sql`${workItems.parentId}`,
    isSubtask: sql`exists (select 1 from item_types t where t.id = ${workItems.itemTypeId} and t.level = 'subtask')`,
  };
  return sql`(${workItems.deletedAt} is null
    and ${workItems.projectId} in (select a.project_id from ${projectAccess(user, projectId)} a where a.permission = ${permission})
    and not ${excluded(user, item)})`;
}

/** Whether a user, given as SQL such as a column, holds a permission on an item (an ID or SQL). */
export function holdsOnItem(userId: SQL, itemId: string | SQL, permission: ProjectPermission): SQL {
  return sql`exists (select 1 from ${itemAccess(userId, { itemId })} a where a.permission = ${permission})`;
}

export async function getItemPermissions(
  tx: Transaction,
  userId: string,
  itemId: string,
): Promise<Set<ProjectPermission>> {
  const rows = await tx.execute<{ permission: ProjectPermission }>(
    sql`select a.permission from ${itemAccess(userId, { itemId })} a`,
  );
  return new Set(rows.map((row) => row.permission));
}

export type ItemRow = typeof workItems.$inferSelect;
export type AuthorizedItem = {
  user: AuthorizedUser;
  item: ItemRow;
  project: typeof projects.$inferSelect;
  level: "epic" | "standard" | "subtask";
  permissions: Set<ProjectPermission>;
};

/** An item by ID, or by its project's key and its number. */
export type ItemRef = { id: string } | { projectKey: string; number: number };

/**
 * Missing, hidden and restricted items are all not found (12.7). An item the user can view but not
 * change this way is forbidden. Changes lock the item row, so changes to one item take turns.
 */
export async function requireItemPermission(
  tx: Transaction,
  actor: Actor | null,
  ref: ItemRef,
  permission: ProjectPermission,
  options: { lock?: boolean } = {},
): Promise<AuthorizedItem> {
  const user = await requireUser(tx, actor);
  const select = async (where: SQL | undefined) => {
    const query = tx
      .select({ item: workItems, project: projects, level: itemTypes.level })
      .from(workItems)
      .innerJoin(projects, eq(projects.id, workItems.projectId))
      .innerJoin(itemTypes, eq(itemTypes.id, workItems.itemTypeId))
      .where(where)
      .$dynamic();
    const [found] = options.lock ? await query.for("no key update", { of: workItems }) : await query;
    return found;
  };
  let row: Awaited<ReturnType<typeof select>>;
  if ("id" in ref) {
    row = await select(eq(workItems.id, ref.id));
  } else {
    row = await select(
      and(
        eq(projects.organizationId, user.organizationId),
        eq(projects.key, ref.projectKey),
        eq(workItems.number, ref.number),
      ),
    );
    // An old key still reaches the item: the key it had before a move, or its project's old key
    // (1.7, 2.8, Phase 18 C1). Whether the reader may see it is decided below, as for any item.
    if (!row) {
      const [moved] = await tx
        .select({ itemId: itemKeyHistory.itemId })
        .from(itemKeyHistory)
        .where(
          and(
            eq(itemKeyHistory.organizationId, user.organizationId),
            eq(itemKeyHistory.oldProjectKey, ref.projectKey),
            eq(itemKeyHistory.oldNumber, ref.number),
          ),
        );
      if (moved) {
        row = await select(eq(workItems.id, moved.itemId));
      } else {
        const [renamed] = await tx
          .select({ projectId: projectKeyHistory.projectId })
          .from(projectKeyHistory)
          .where(
            and(
              eq(projectKeyHistory.organizationId, user.organizationId),
              eq(projectKeyHistory.oldKey, ref.projectKey),
            ),
          );
        if (renamed) {
          row = await select(and(eq(workItems.projectId, renamed.projectId), eq(workItems.number, ref.number)));
        }
      }
    }
  }
  if (!row || row.item.organizationId !== user.organizationId) throw new AppError("not_found");

  const permissions = await getItemPermissions(tx, user.id, row.item.id);
  if (!permissions.has("project.browse")) throw new AppError("not_found");
  if (!permissions.has(permission)) throw new AppError("forbidden");
  // Every change in an archived project is refused (1.6, Phase 18 D2).
  if (row.project.archivedAt && permission !== "project.browse") throw new AppError("archived");
  return { user, item: row.item, project: row.project, level: row.level, permissions };
}
