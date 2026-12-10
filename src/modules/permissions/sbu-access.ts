import { and, eq, sql, type SQL } from "drizzle-orm";

import { groups, sbuMemberships, sbus } from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import type { Transaction } from "@/infrastructure/transactions/with-transaction";

import { requirePermission, requireUser, type Actor, type AuthorizedUser } from "./authorize";

export type SbuPermission =
  | "sbu.view-members"
  | "sbu.manage-members"
  | "sbu.manage-groups"
  | "sbu.manage-settings"
  | "sbu.create-project"
  | "sbu.review-access"
  | "sbu.view-audit";

const ADMIN_PERMISSIONS: readonly SbuPermission[] = [
  "sbu.view-members",
  "sbu.manage-members",
  "sbu.manage-groups",
  "sbu.manage-settings",
  "sbu.create-project",
  "sbu.review-access",
  "sbu.view-audit",
];

/** Organization admins manage people and names, but see no projects or SBU groups (Phase 4 D2, D15). */
const ORGANIZATION_PERMISSIONS: readonly SbuPermission[] = [
  "sbu.view-members",
  "sbu.manage-members",
  "sbu.manage-settings",
];

export async function getSbuPermissions(
  tx: Transaction,
  user: AuthorizedUser,
  sbuId: string,
): Promise<Set<SbuPermission>> {
  const [membership] = await tx
    .select({ role: sbuMemberships.role })
    .from(sbuMemberships)
    .where(and(eq(sbuMemberships.sbuId, sbuId), eq(sbuMemberships.userId, user.id)));
  return new Set([
    ...(membership?.role === "admin" ? ADMIN_PERMISSIONS : []),
    ...(user.permissions.has("sbus.manage") ? ORGANIZATION_PERMISSIONS : []),
  ]);
}

/**
 * The SBUs where a user holds a permission, as a subquery of SBU IDs for list filters. The same
 * rule as getSbuPermissions.
 */
export function sbusWith(user: AuthorizedUser, permission: SbuPermission): SQL {
  const asAdmin = ADMIN_PERMISSIONS.includes(permission);
  const asOrganization =
    user.permissions.has("sbus.manage") && ORGANIZATION_PERMISSIONS.includes(permission);
  if (asOrganization) {
    return sql`(select s.id from sbus s where s.organization_id = ${user.organizationId})`;
  }
  if (!asAdmin) return sql`(select null::uuid where false)`;
  return sql`(select m.sbu_id from sbu_memberships m where m.user_id = ${user.id} and m.role = 'admin')`;
}

export type AuthorizedSbu = {
  user: AuthorizedUser;
  sbu: typeof sbus.$inferSelect;
  permissions: Set<SbuPermission>;
};

/** SBU names are visible to everyone, so a refusal is forbidden. Changes lock the SBU first. */
export async function requireSbuPermission(
  tx: Transaction,
  actor: Actor | null,
  sbuId: string,
  permission: SbuPermission,
  options: { lock?: boolean } = {},
): Promise<AuthorizedSbu> {
  const query = tx.select().from(sbus).where(eq(sbus.id, sbuId)).$dynamic();
  const [sbu] = options.lock ? await query.for("no key update") : await query;
  const user = await requireUser(tx, actor);
  if (!sbu || sbu.organizationId !== user.organizationId) throw new AppError("not_found");

  const permissions = await getSbuPermissions(tx, user, sbu.id);
  if (!permissions.has(permission)) throw new AppError("forbidden");
  return { user, sbu, permissions };
}

/** A missing group and one the actor doesn't manage are both not found. */
export async function requireManagedGroup(
  tx: Transaction,
  actor: Actor | null,
  groupId: string,
  options: { lock?: boolean } = {},
): Promise<{ user: AuthorizedUser; group: typeof groups.$inferSelect }> {
  const user = await requireUser(tx, actor);
  const [found] = await tx
    .select({ sbuId: groups.sbuId })
    .from(groups)
    .where(and(eq(groups.id, groupId), eq(groups.organizationId, user.organizationId)));
  if (!found) throw new AppError("not_found");

  try {
    if (found.sbuId) {
      await requireSbuPermission(tx, actor, found.sbuId, "sbu.manage-groups", options);
    } else {
      await requirePermission(tx, actor, "groups.manage");
    }
  } catch (error) {
    if (error instanceof AppError && error.code === "forbidden") throw new AppError("not_found");
    throw error;
  }

  const query = tx.select().from(groups).where(eq(groups.id, groupId)).$dynamic();
  const [group] = options.lock ? await query.for("update") : await query;
  if (!group) throw new AppError("not_found");
  return { user, group };
}
