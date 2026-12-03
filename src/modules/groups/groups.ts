import { and, asc, count, countDistinct, eq, isNull, ne, sql } from "drizzle-orm";

import type { Database } from "@/db";
import {
  groupMemberships,
  groups,
  projectRoleGrants,
  projects,
  sbuMemberships,
  users,
  workItemRestrictionMembers,
} from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import { updateVersioned } from "@/infrastructure/transactions/update-versioned";
import { withTransaction, type Transaction } from "@/infrastructure/transactions/with-transaction";
import type { AuditDetails, AuditEventName } from "@/modules/auditing/audit-event-definitions";
import { writeAuditEvent } from "@/modules/auditing/write-audit-event";
import { createNotice } from "@/modules/auth/account-events";
import { requirePermission, type Actor } from "@/modules/permissions/authorize";
import { requireManagedGroup, requireSbuPermission } from "@/modules/permissions/sbu-access";

type GroupRow = typeof groups.$inferSelect;
type GroupEvent = Extract<AuditEventName, `groups.${string}`>;

async function audit<E extends GroupEvent>(
  tx: Transaction,
  actor: Actor,
  group: GroupRow,
  event: E,
  details: AuditDetails<E>,
): Promise<void> {
  await writeAuditEvent(tx, {
    organizationId: group.organizationId,
    event,
    actor: { type: "user", userId: actor.userId },
    target: { type: "group", id: group.id },
    sbuId: group.sbuId,
    details,
    requestId: actor.requestId,
  });
}

const summary = {
  id: groups.id,
  name: groups.name,
  // Written out, because Drizzle leaves table names off columns in a single-table select.
  memberCount: sql<number>`(select count(*)::int from group_memberships m where m.group_id = groups.id)`,
};

/** Organization groups are managed by organization admins (12.1). */
export async function listOrganizationGroups(database: Database, actor: Actor | null) {
  return withTransaction(database, async (tx) => {
    const { organizationId } = await requirePermission(tx, actor, "groups.manage");
    return tx
      .select(summary)
      .from(groups)
      .where(and(eq(groups.organizationId, organizationId), isNull(groups.sbuId)))
      .orderBy(asc(sql`lower(${groups.name})`));
  });
}

/** SBU groups are managed by SBU admins (12.1). */
export async function listSbuGroups(database: Database, actor: Actor | null, sbuId: string) {
  return withTransaction(database, async (tx) => {
    await requireSbuPermission(tx, actor, sbuId, "sbu.manage-groups");
    return tx
      .select(summary)
      .from(groups)
      .where(eq(groups.sbuId, sbuId))
      .orderBy(asc(sql`lower(${groups.name})`));
  });
}

/** The number of projects is shown, never their names (Phase 4 D8). */
export async function getGroup(database: Database, actor: Actor | null, groupId: string) {
  return withTransaction(database, async (tx) => {
    const { group } = await requireManagedGroup(tx, actor, groupId);
    const members = await tx
      .select({ userId: users.id, name: users.name, email: users.email, status: users.status })
      .from(groupMemberships)
      .innerJoin(users, eq(users.id, groupMemberships.userId))
      .where(eq(groupMemberships.groupId, group.id))
      .orderBy(asc(sql`lower(${users.name})`), asc(users.id));
    const [used] = await tx
      .select({ total: countDistinct(projectRoleGrants.projectId) })
      .from(projectRoleGrants)
      .where(eq(projectRoleGrants.groupId, group.id));
    return {
      id: group.id,
      name: group.name,
      sbuId: group.sbuId,
      version: group.version,
      members,
      projectCount: used.total,
    };
  });
}

/** An organization group when no SBU is given. */
export async function createGroup(
  database: Database,
  actor: Actor | null,
  input: { sbuId: string | null; name: string },
): Promise<string> {
  return withTransaction(database, async (tx) => {
    const { organizationId } = input.sbuId
      ? (await requireSbuPermission(tx, actor, input.sbuId, "sbu.manage-groups", { lock: true }))
          .user
      : await requirePermission(tx, actor, "groups.manage");
    const [group] = await tx
      .insert(groups)
      .values({ organizationId, sbuId: input.sbuId, name: input.name })
      .onConflictDoNothing()
      .returning();
    if (!group) throw new AppError("conflict");
    await audit(tx, actor!, group, "groups.created", {});
    return group.id;
  });
}

export async function renameGroup(
  database: Database,
  actor: Actor | null,
  input: { groupId: string; name: string; expectedVersion: number },
): Promise<void> {
  await withTransaction(database, async (tx) => {
    const { group } = await requireManagedGroup(tx, actor, input.groupId, { lock: true });
    const [taken] = await tx
      .select({ total: count() })
      .from(groups)
      .where(
        and(
          eq(groups.organizationId, group.organizationId),
          group.sbuId ? eq(groups.sbuId, group.sbuId) : isNull(groups.sbuId),
          ne(groups.id, group.id),
          sql`lower(${groups.name}) = lower(${input.name})`,
        ),
      );
    if (taken.total > 0) throw new AppError("conflict");
    await updateVersioned(
      tx,
      groups,
      { id: group.id, expectedVersion: input.expectedVersion },
      { name: input.name },
    );
    await audit(tx, actor!, group, "groups.renamed", {});
  });
}

/** Ends all access through the group (D8). */
export async function deleteGroup(
  database: Database,
  actor: Actor | null,
  groupId: string,
): Promise<void> {
  await withTransaction(database, async (tx) => {
    const { group } = await requireManagedGroup(tx, actor, groupId, { lock: true });
    await tx.delete(projectRoleGrants).where(eq(projectRoleGrants.groupId, group.id));
    // Leaving a restriction narrows who sees an item, never widens it (Phase 5 D21).
    await tx
      .delete(workItemRestrictionMembers)
      .where(eq(workItemRestrictionMembers.groupId, group.id));
    await tx.delete(groupMemberships).where(eq(groupMemberships.groupId, group.id));
    await tx.delete(groups).where(eq(groups.id, group.id));
    await audit(tx, actor!, group, "groups.deleted", {});
  });
}

/** Tells the admins of every SBU whose projects the group opens that an organization admin joined it (C2). */
async function recordSelfGrant(
  tx: Transaction,
  actor: Actor,
  group: GroupRow,
  emailEnabled: boolean,
): Promise<void> {
  await audit(tx, actor, group, "groups.access-self-granted", {});
  const affected = await tx
    .selectDistinct({ id: users.id, organizationId: users.organizationId })
    .from(projectRoleGrants)
    .innerJoin(projects, eq(projects.id, projectRoleGrants.projectId))
    .innerJoin(
      sbuMemberships,
      and(eq(sbuMemberships.sbuId, projects.sbuId), eq(sbuMemberships.role, "admin")),
    )
    .innerJoin(users, eq(users.id, sbuMemberships.userId))
    .where(
      and(
        eq(projectRoleGrants.groupId, group.id),
        eq(users.status, "active"),
        ne(users.id, actor.userId),
      ),
    );
  for (const person of affected) {
    await createNotice(tx, person, "admin_self_granted", emailEnabled);
  }
}

/** Members of an SBU group must belong to the SBU (D3). */
export async function addGroupMember(
  database: Database,
  actor: Actor | null,
  input: { groupId: string; userId: string; emailEnabled: boolean },
): Promise<void> {
  await withTransaction(database, async (tx) => {
    const { group } = await requireManagedGroup(tx, actor, input.groupId, { lock: true });
    const [user] = await tx
      .select()
      .from(users)
      .where(and(eq(users.id, input.userId), eq(users.organizationId, group.organizationId)))
      .for("no key update");
    if (user?.status !== "active") throw new AppError("not_found");
    if (group.sbuId) {
      const [member] = await tx
        .select({ id: sbuMemberships.id })
        .from(sbuMemberships)
        .where(and(eq(sbuMemberships.sbuId, group.sbuId), eq(sbuMemberships.userId, user.id)));
      if (!member) throw new AppError("not_found");
    }

    const [added] = await tx
      .insert(groupMemberships)
      .values({ organizationId: group.organizationId, groupId: group.id, userId: user.id })
      .onConflictDoNothing()
      .returning({ id: groupMemberships.id });
    if (!added) throw new AppError("conflict");
    await audit(tx, actor!, group, "groups.member-added", { userId: user.id });
    // An SBU admin already administers everything their SBU's groups can open.
    if (!group.sbuId && user.id === actor!.userId) {
      await recordSelfGrant(tx, actor!, group, input.emailEnabled);
    }
  });
}

export async function removeGroupMember(
  database: Database,
  actor: Actor | null,
  input: { groupId: string; userId: string },
): Promise<void> {
  await withTransaction(database, async (tx) => {
    const { group } = await requireManagedGroup(tx, actor, input.groupId, { lock: true });
    const [removed] = await tx
      .delete(groupMemberships)
      .where(
        and(eq(groupMemberships.groupId, group.id), eq(groupMemberships.userId, input.userId)),
      )
      .returning({ id: groupMemberships.id });
    if (!removed) throw new AppError("not_found");
    await audit(tx, actor!, group, "groups.member-removed", { userId: input.userId });
  });
}
