import { eq, sql, type SQL } from "drizzle-orm";

import { projects } from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import type { Transaction } from "@/infrastructure/transactions/with-transaction";

import { requireUser, type Actor, type AuthorizedUser } from "./authorize";
import { PROJECT_PERMISSIONS, type ProjectPermission } from "./project-permissions";

const everything = sql.join(
  PROJECT_PERMISSIONS.map((permission) => sql`(${permission}::text)`),
  sql`, `,
);

/** Whether a user is in a group. An SBU's group counts only while they belong to the SBU (12.8). */
export function inGroup(groupId: SQL, userId: SQL): SQL {
  return sql`exists (
    select 1
    from group_memberships gm
    join groups gr on gr.id = gm.group_id
    where gm.group_id = ${groupId} and gm.user_id = ${userId} and (
      gr.sbu_id is null
      or exists (
        select 1 from sbu_memberships m where m.sbu_id = gr.sbu_id and m.user_id = ${userId}
      )
    )
  )`;
}

/**
 * Every (project_id, permission) a user has: the roles they hold through a grant to them, a group or
 * an SBU they belong to, and Administrator on their own SBU's projects as an SBU admin (Phase 4 C4).
 * Grants only add (`README.md` 6). The only definition of project access: single checks and list
 * filters both use it (D21). Item access (`item-access.ts`) adds restricted items on top.
 *
 * Giving a project, as an ID or SQL, only limits the work; the answer for that project is the same.
 */
export function projectAccess(userId: string | SQL, projectId?: string | SQL): SQL {
  return sql`(
    select distinct p.id as project_id, given.permission
    from projects p
    join users u on u.id = ${userId} and u.status = 'active' and u.organization_id = p.organization_id
      ${projectId === undefined ? sql`` : sql`and p.id = ${projectId}`}
    cross join lateral (
      select g.role
      from project_role_grants g
      where g.project_id = p.id and (
        g.user_id = u.id
        or exists (
          select 1 from sbu_memberships m where m.sbu_id = g.sbu_id and m.user_id = u.id
        )
        or ${inGroup(sql`g.group_id`, sql`u.id`)}
      )
      union all
      select 'administrator'
      where exists (
        select 1 from sbu_memberships m
        where m.sbu_id = p.sbu_id and m.user_id = u.id and m.role = 'admin'
      )
    ) held
    cross join lateral (
      select 'project.browse'::text as permission
      union all
      select rp.permission
      from project_role_permissions rp
      where rp.project_id = p.id and rp.role = held.role
      union all
      select a.permission
      from (values ${everything}) as a (permission)
      where held.role = 'administrator'
    ) given
  )`;
}

/** A filter for queries on projects. */
export function projectFilter(userId: string, permission: ProjectPermission): SQL {
  return sql`${projects.id} in (select a.project_id from ${projectAccess(userId)} a where a.permission = ${permission})`;
}

/** Whether a user, given as SQL such as a column, holds a permission on a project (an ID or SQL). */
export function holdsOnProject(userId: SQL, projectId: string | SQL, permission: ProjectPermission): SQL {
  return sql`exists (select 1 from ${projectAccess(userId, projectId)} a where a.project_id = ${projectId} and a.permission = ${permission})`;
}

export async function getProjectPermissions(
  tx: Transaction,
  userId: string,
  projectId: string,
): Promise<Set<ProjectPermission>> {
  const rows = await tx.execute<{ permission: ProjectPermission }>(
    sql`select a.permission from ${projectAccess(userId, projectId)} a where a.project_id = ${projectId}`,
  );
  return new Set(rows.map((row) => row.permission));
}

export type AuthorizedProject = {
  user: AuthorizedUser;
  project: typeof projects.$inferSelect;
  permissions: Set<ProjectPermission>;
};

/**
 * A missing project and one the user can't browse are both not found. Changes lock the project
 * first, so changes to one project take turns. Found by ID or by key.
 */
export async function requireProjectPermission(
  tx: Transaction,
  actor: Actor | null,
  project: { id: string } | { key: string },
  permission: ProjectPermission,
  options: { lock?: boolean; allowArchived?: boolean } = {},
): Promise<AuthorizedProject> {
  const user = await requireUser(tx, actor);
  const where =
    "id" in project
      ? eq(projects.id, project.id)
      : sql`${projects.key} = ${project.key} and ${projects.organizationId} = ${user.organizationId}`;
  const query = tx.select().from(projects).where(where).$dynamic();
  const [row] = options.lock ? await query.for("no key update") : await query;
  if (!row || row.organizationId !== user.organizationId) throw new AppError("not_found");

  const permissions = await getProjectPermissions(tx, user.id, row.id);
  if (!permissions.has("project.browse")) throw new AppError("not_found");
  if (!permissions.has(permission)) throw new AppError("forbidden");
  // Every change in an archived project is refused (1.6, Phase 18 D2). Restoring it is the one way out.
  if (row.archivedAt && permission !== "project.browse" && !options.allowArchived) {
    throw new AppError("archived");
  }
  return { user, project: row, permissions };
}
