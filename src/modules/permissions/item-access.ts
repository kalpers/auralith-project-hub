import { and, eq, sql, type SQL } from "drizzle-orm";

import { itemTypes, projects, workItems } from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import type { Transaction } from "@/infrastructure/transactions/with-transaction";

import { requireUser, type Actor, type AuthorizedUser } from "./authorize";
import { inGroup, projectAccess } from "./project-access";
import type { ProjectPermission } from "./project-permissions";

/** Where item access is worked out. A smaller scope does less work, never gives another answer. */
export type ItemScope = { projectId: string | SQL } | { itemId: string | SQL } | undefined;

const asUser = (userId: string | SQL): SQL =>
  typeof userId === "string" ? sql`${userId}::uuid` : userId;

/**
 * Whether a restriction excludes a user from an item, given as the SQL alias `i` with its type `t`.
 * A subtask follows its parent's restriction and has none of its own (12.5, D21).
 */
function excluded(userId: SQL): SQL {
  return sql`exists (
    select 1 from work_item_restrictions r
    where r.item_id = case when t.level = 'subtask' then i.parent_id else i.id end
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
export function itemAccess(userId: string | SQL, scope?: ItemScope): SQL {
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
    where ${where} and not ${excluded(user)}
  )`;
}

/** A filter for queries on work items. */
export function itemFilter(userId: string, permission: ProjectPermission, projectId?: string): SQL {
  const scope = projectId ? { projectId } : undefined;
  return sql`${workItems.id} in (select a.item_id from ${itemAccess(userId, scope)} a where a.permission = ${permission})`;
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
  const where =
    "id" in ref
      ? eq(workItems.id, ref.id)
      : and(
          eq(projects.organizationId, user.organizationId),
          eq(projects.key, ref.projectKey),
          eq(workItems.number, ref.number),
        );
  const query = tx
    .select({ item: workItems, project: projects, level: itemTypes.level })
    .from(workItems)
    .innerJoin(projects, eq(projects.id, workItems.projectId))
    .innerJoin(itemTypes, eq(itemTypes.id, workItems.itemTypeId))
    .where(where)
    .$dynamic();
  const [row] = options.lock ? await query.for("no key update", { of: workItems }) : await query;
  if (!row || row.item.organizationId !== user.organizationId) throw new AppError("not_found");

  const permissions = await getItemPermissions(tx, user.id, row.item.id);
  if (!permissions.has("project.browse")) throw new AppError("not_found");
  if (!permissions.has(permission)) throw new AppError("forbidden");
  return { user, item: row.item, project: row.project, level: row.level, permissions };
}
