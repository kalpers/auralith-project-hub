import { and, asc, count, countDistinct, eq, isNotNull, isNull, ne, sql } from "drizzle-orm";

import type { Database } from "@/db";
import {
  accountNotices,
  dashboards,
  recentViews,
  groupMemberships,
  itemWatches,
  notificationPreferences,
  notifications,
  organizationRoleAssignments,
  organizations,
  projectRoleGrants,
  savedFilters,
  sbuMemberships,
  sbus,
  twoStepCredentials,
  users,
} from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import { updateVersioned } from "@/infrastructure/transactions/update-versioned";
import { withTransaction, type Transaction } from "@/infrastructure/transactions/with-transaction";
import type { AuditEventName } from "@/modules/auditing/audit-event-definitions";
import { writeAuditEvent } from "@/modules/auditing/write-audit-event";
import { createNotice, requestEmail } from "@/modules/auth/account-events";
import { cancelLinks, createLink, type LinkPurpose } from "@/modules/auth/account-links";
import { endSessions } from "@/modules/auth/sessions";
import { deleteTwoStep } from "@/modules/auth/two-step";
import { requirePermission, type Actor } from "@/modules/permissions/authorize";
import { forgetProfile } from "./profiles";
import { removeSbuAdminRoles } from "@/modules/sbus/admin-roles";

export const FORMER_USER_NAME = "Former user";

type User = typeof users.$inferSelect;
/** Email sends a link to the user. Shown returns it to the admin once. */
export type Delivery = "email" | "shown";

// Written out, because Drizzle leaves table names off columns in a single-table select.
const hasTwoStep = sql<boolean>`exists (select 1 from two_step_credentials t where t.user_id = users.id and t.confirmed_at is not null)`;
const isAdmin = sql<boolean>`exists (select 1 from organization_role_assignments r where r.user_id = users.id and r.role = 'admin')`;
const isLocked = sql<boolean>`coalesce(${users.lockedUntil} > clock_timestamp(), false)`;

const summary = {
  id: users.id,
  name: users.name,
  email: users.email,
  status: users.status,
  version: users.version,
  createdAt: users.createdAt,
  hasTwoStep,
  isAdmin,
  isLocked,
};

async function loadUser(tx: Transaction, organizationId: string, userId: string): Promise<User> {
  const [user] = await tx
    .select()
    .from(users)
    .where(and(eq(users.id, userId), eq(users.organizationId, organizationId)))
    .for("no key update");
  if (!user) throw new AppError("not_found");
  return user;
}

/** Makes changes to who is an active admin take turns. */
async function lockAdmins(tx: Transaction): Promise<void> {
  await tx.select({ id: organizations.id }).from(organizations).for("no key update");
}

async function assertAnotherActiveAdmin(tx: Transaction, userId: string): Promise<void> {
  const [others] = await tx
    .select({ total: count() })
    .from(organizationRoleAssignments)
    .innerJoin(users, eq(users.id, organizationRoleAssignments.userId))
    .where(
      and(
        eq(organizationRoleAssignments.role, "admin"),
        eq(users.status, "active"),
        ne(users.id, userId),
      ),
    );
  if (others.total === 0) throw new AppError("conflict");
}

async function removeAdminRole(tx: Transaction, userId: string): Promise<boolean> {
  const removed = await tx
    .delete(organizationRoleAssignments)
    .where(
      and(
        eq(organizationRoleAssignments.userId, userId),
        eq(organizationRoleAssignments.role, "admin"),
      ),
    )
    .returning({ id: organizationRoleAssignments.id });
  return removed.length > 0;
}

type SimpleEvent = Extract<
  AuditEventName,
  | "auth.unlocked"
  | "auth.two-step-removed"
  | "organization.admin-added"
  | "organization.admin-removed"
  | "users.invited"
  | "users.name-changed"
  | "users.email-changed"
  | "users.deactivated"
  | "users.reactivated"
  | "users.anonymized"
>;

async function audit(
  tx: Transaction,
  actor: Actor,
  target: { id: string; organizationId: string },
  event: SimpleEvent,
): Promise<void> {
  await writeAuditEvent(tx, {
    organizationId: target.organizationId,
    event,
    actor: { type: "user", userId: actor.userId },
    target: { type: "user", id: target.id },
    details: {},
    requestId: actor.requestId,
  });
}

export async function listUsers(database: Database, actor: Actor | null) {
  return withTransaction(database, async (tx) => {
    const { organizationId } = await requirePermission(tx, actor, "users.view");
    return tx
      .select(summary)
      .from(users)
      .where(eq(users.organizationId, organizationId))
      .orderBy(asc(sql`lower(${users.name})`), asc(users.id));
  });
}

export async function getUser(database: Database, actor: Actor | null, userId: string) {
  return withTransaction(database, async (tx) => {
    const { organizationId } = await requirePermission(tx, actor, "users.view");
    const [user] = await tx
      .select(summary)
      .from(users)
      .where(and(eq(users.id, userId), eq(users.organizationId, organizationId)));
    if (!user) throw new AppError("not_found");

    // Counts only for groups and projects, whose names an organization admin may not see (D9, D15).
    const memberOf = await tx
      .select({ name: sbus.name })
      .from(sbuMemberships)
      .innerJoin(sbus, eq(sbus.id, sbuMemberships.sbuId))
      .where(eq(sbuMemberships.userId, user.id))
      .orderBy(asc(sql`lower(${sbus.name})`));
    const [inGroups] = await tx
      .select({ total: count() })
      .from(groupMemberships)
      .where(eq(groupMemberships.userId, user.id));
    const [granted] = await tx
      .select({ total: countDistinct(projectRoleGrants.projectId) })
      .from(projectRoleGrants)
      .where(eq(projectRoleGrants.userId, user.id));
    return {
      ...user,
      sbuNames: memberOf.map(({ name }) => name),
      groupCount: inGroups.total,
      directGrantCount: granted.total,
    };
  });
}

async function deliverLink(
  tx: Transaction,
  actor: Actor,
  user: User,
  purpose: LinkPurpose,
  delivery: Delivery,
  emailEnabled: boolean,
): Promise<string | undefined> {
  if (delivery === "email") {
    if (!emailEnabled) throw new AppError("conflict");
    await requestEmail(
      tx,
      purpose === "invitation" ? "account.invitation-requested" : "account.reset-requested",
      user,
    );
    return undefined;
  }
  return createLink(tx, {
    user,
    purpose,
    delivery,
    actor: { type: "user", userId: actor.userId },
    requestId: actor.requestId,
  });
}

/** Invites someone. An address that is already in use is a conflict. */
export async function inviteUser(
  database: Database,
  actor: Actor | null,
  input: { email: string; name: string; delivery: Delivery; emailEnabled: boolean },
): Promise<{ userId: string; link?: string }> {
  return withTransaction(database, async (tx) => {
    const { organizationId } = await requirePermission(tx, actor, "users.invite");
    const [user] = await tx
      .insert(users)
      .values({ organizationId, email: input.email, name: input.name })
      .onConflictDoNothing({ target: users.email })
      .returning();
    if (!user) throw new AppError("conflict");
    await audit(tx, actor!, user, "users.invited");
    const link = await deliverLink(
      tx,
      actor!,
      user,
      "invitation",
      input.delivery,
      input.emailEnabled,
    );
    return { userId: user.id, link };
  });
}

export async function renewInvitation(
  database: Database,
  actor: Actor | null,
  input: { userId: string; delivery: Delivery; emailEnabled: boolean },
): Promise<{ link?: string }> {
  return withTransaction(database, async (tx) => {
    const { organizationId } = await requirePermission(tx, actor, "users.invite");
    const user = await loadUser(tx, organizationId, input.userId);
    if (user.status !== "invited") throw new AppError("conflict");
    return {
      link: await deliverLink(tx, actor!, user, "invitation", input.delivery, input.emailEnabled),
    };
  });
}

/** A link shown to an admin lets them sign in as the user, so the user is always told. */
export async function createResetLink(
  database: Database,
  actor: Actor | null,
  input: { userId: string; delivery: Delivery; emailEnabled: boolean },
): Promise<{ link?: string }> {
  return withTransaction(database, async (tx) => {
    const { organizationId } = await requirePermission(tx, actor, "users.manage");
    const user = await loadUser(tx, organizationId, input.userId);
    if (user.status !== "active") throw new AppError("conflict");
    const link = await deliverLink(
      tx,
      actor!,
      user,
      "reset",
      input.delivery,
      input.emailEnabled,
    );
    if (link) await createNotice(tx, user, "reset_link_created", input.emailEnabled);
    return { link };
  });
}

export async function updateUser(
  database: Database,
  actor: Actor | null,
  input: {
    userId: string;
    expectedVersion: number;
    name: string;
    email: string;
    emailEnabled: boolean;
  },
): Promise<void> {
  await withTransaction(database, async (tx) => {
    const { organizationId } = await requirePermission(tx, actor, "users.manage");
    const user = await loadUser(tx, organizationId, input.userId);
    if (user.status === "anonymized") throw new AppError("conflict");

    if (input.email !== user.email) {
      const [taken] = await tx
        .select({ id: users.id })
        .from(users)
        .where(eq(users.email, input.email));
      if (taken) throw new AppError("conflict");
    }
    await updateVersioned(
      tx,
      users,
      { id: user.id, expectedVersion: input.expectedVersion },
      { name: input.name, email: input.email },
    );
    if (input.name !== user.name) await audit(tx, actor!, user, "users.name-changed");
    if (input.email !== user.email) {
      await cancelLinks(tx, user.id);
      await audit(tx, actor!, user, "users.email-changed");
      await createNotice(tx, user, "email_changed", input.emailEnabled);
    }
  });
}

export async function unlockUser(
  database: Database,
  actor: Actor | null,
  userId: string,
): Promise<void> {
  await withTransaction(database, async (tx) => {
    const { organizationId } = await requirePermission(tx, actor, "users.manage");
    const user = await loadUser(tx, organizationId, userId);
    await tx
      .update(users)
      .set({ failedAttempts: 0, lockCount: 0, lockedUntil: null })
      .where(eq(users.id, user.id));
    await audit(tx, actor!, user, "auth.unlocked");
  });
}

export async function removeUserTwoStep(
  database: Database,
  actor: Actor | null,
  input: { userId: string; emailEnabled: boolean },
): Promise<void> {
  await withTransaction(database, async (tx) => {
    const { organizationId } = await requirePermission(tx, actor, "users.manage");
    const user = await loadUser(tx, organizationId, input.userId);
    if (user.status !== "active" || !(await deleteTwoStep(tx, user.id))) {
      throw new AppError("conflict");
    }
    await endSessions(tx, user.id);
    await audit(tx, actor!, user, "auth.two-step-removed");
    await createNotice(tx, user, "two_step_removed", input.emailEnabled);
  });
}

/** Ends sessions and links at once, and removes the admin role. */
export async function deactivateUser(
  database: Database,
  actor: Actor | null,
  userId: string,
): Promise<void> {
  await withTransaction(database, async (tx) => {
    await lockAdmins(tx);
    const authorized = await requirePermission(tx, actor, "users.manage");
    const user = await loadUser(tx, authorized.organizationId, userId);
    if (user.status !== "active" && user.status !== "invited") throw new AppError("conflict");
    if (await removeAdminRole(tx, user.id)) {
      // Otherwise users.manage alone could remove an admin.
      if (!authorized.permissions.has("organization.manage-admins")) {
        throw new AppError("forbidden");
      }
      await assertAnotherActiveAdmin(tx, user.id);
      await audit(tx, actor!, user, "organization.admin-removed");
    }
    await tx
      .update(users)
      .set({ status: "deactivated", version: sql`${users.version} + 1` })
      .where(eq(users.id, user.id));
    await endSessions(tx, user.id);
    await cancelLinks(tx, user.id);
    await removeSbuAdminRoles(tx, actor!, user);
    await audit(tx, actor!, user, "users.deactivated");
  });
}

export async function reactivateUser(
  database: Database,
  actor: Actor | null,
  userId: string,
): Promise<void> {
  await withTransaction(database, async (tx) => {
    const { organizationId } = await requirePermission(tx, actor, "users.manage");
    const user = await loadUser(tx, organizationId, userId);
    if (user.status !== "deactivated") throw new AppError("conflict");
    await tx
      .update(users)
      .set({
        status: user.passwordHash ? "active" : "invited",
        version: sql`${users.version} + 1`,
      })
      .where(eq(users.id, user.id));
    await audit(tx, actor!, user, "users.reactivated");
  });
}

/** Can't be undone. The row and ID stay, so work and audit keep their references. */
export async function anonymizeUser(
  database: Database,
  actor: Actor | null,
  userId: string,
): Promise<void> {
  await withTransaction(database, async (tx) => {
    const { organizationId } = await requirePermission(tx, actor, "users.manage");
    const user = await loadUser(tx, organizationId, userId);
    if (user.status !== "deactivated") throw new AppError("conflict");
    await tx
      .update(users)
      .set({
        status: "anonymized",
        name: FORMER_USER_NAME,
        email: null,
        passwordHash: null,
        failedAttempts: 0,
        lockCount: 0,
        lockedUntil: null,
        version: sql`${users.version} + 1`,
      })
      .where(eq(users.id, user.id));
    await deleteTwoStep(tx, user.id);
    await tx.delete(sbuMemberships).where(eq(sbuMemberships.userId, user.id));
    await tx.delete(groupMemberships).where(eq(groupMemberships.userId, user.id));
    await tx.delete(projectRoleGrants).where(eq(projectRoleGrants.userId, user.id));
    await tx.delete(accountNotices).where(eq(accountNotices.userId, user.id));
    // Their notices, watches and choices go too (Phase 13 D19).
    await tx.delete(notifications).where(eq(notifications.userId, user.id));
    await tx.delete(itemWatches).where(eq(itemWatches.userId, user.id));
    await tx.delete(notificationPreferences).where(eq(notificationPreferences.userId, user.id));
    // Their saved filters go too, with their shares and quick filters (Phase 14 D21).
    await tx.delete(savedFilters).where(eq(savedFilters.ownerUserId, user.id));
    // And their dashboards, with their shares and gadgets (Phase 16 D15).
    await tx.delete(dashboards).where(eq(dashboards.ownerUserId, user.id));
    // Their title, photo and remembered views go too (Phase 17 D14, D5).
    await forgetProfile(tx, user.id);
    await tx.delete(recentViews).where(eq(recentViews.userId, user.id));
    await audit(tx, actor!, user, "users.anonymized");
  });
}

export async function addAdmin(
  database: Database,
  actor: Actor | null,
  userId: string,
): Promise<void> {
  await withTransaction(database, async (tx) => {
    await lockAdmins(tx);
    const { organizationId } = await requirePermission(tx, actor, "organization.manage-admins");
    const user = await loadUser(tx, organizationId, userId);
    if (user.status !== "active") throw new AppError("conflict");
    const added = await tx
      .insert(organizationRoleAssignments)
      .values({ organizationId, userId: user.id, role: "admin" })
      .onConflictDoNothing()
      .returning({ id: organizationRoleAssignments.id });
    if (added.length === 0) throw new AppError("conflict");
    await audit(tx, actor!, user, "organization.admin-added");
  });
}

export async function removeAdmin(
  database: Database,
  actor: Actor | null,
  userId: string,
): Promise<void> {
  await withTransaction(database, async (tx) => {
    await lockAdmins(tx);
    const { organizationId } = await requirePermission(tx, actor, "organization.manage-admins");
    const user = await loadUser(tx, organizationId, userId);
    if (!(await removeAdminRole(tx, user.id))) throw new AppError("conflict");
    await assertAnotherActiveAdmin(tx, user.id);
    await audit(tx, actor!, user, "organization.admin-removed");
  });
}

/** For the install command only. Refuses if an active admin exists. */
export async function createFirstAdmin(
  database: Database,
  input: { email: string; name: string },
): Promise<string> {
  return withTransaction(database, async (tx) => {
    await lockAdmins(tx);
    const [organization] = await tx.select({ id: organizations.id }).from(organizations);
    await assertNoActiveAdmin(tx);

    await tx
      .insert(users)
      .values({ organizationId: organization.id, email: input.email, name: input.name })
      .onConflictDoNothing({ target: users.email });
    const [user] = await tx.select().from(users).where(eq(users.email, input.email));
    if (user.status !== "invited") throw new AppError("conflict");
    const added = await tx
      .insert(organizationRoleAssignments)
      .values({ organizationId: organization.id, userId: user.id, role: "admin" })
      .onConflictDoNothing()
      .returning({ id: organizationRoleAssignments.id });
    if (added.length > 0) {
      await writeAuditEvent(tx, {
        organizationId: organization.id,
        event: "organization.admin-added",
        actor: { type: "system" },
        target: { type: "user", id: user.id },
        details: {},
      });
    }
    return createLink(tx, {
      user,
      purpose: "invitation",
      delivery: "command",
      actor: { type: "system" },
    });
  });
}

async function assertNoActiveAdmin(tx: Transaction): Promise<void> {
  const [admin] = await tx
    .select({ id: users.id })
    .from(users)
    .innerJoin(organizationRoleAssignments, eq(organizationRoleAssignments.userId, users.id))
    .where(and(eq(users.status, "active"), eq(organizationRoleAssignments.role, "admin")))
    .limit(1);
  if (admin) throw new AppError("conflict");
}

/** For the recovery command only. The admin is told, as with any other reset link. */
export async function recoverAdmin(
  database: Database,
  input: { email: string; removeTwoStep: boolean; emailEnabled: boolean },
): Promise<string> {
  return withTransaction(database, async (tx) => {
    const [user] = await tx
      .select()
      .from(users)
      .where(and(eq(users.email, input.email), eq(users.status, "active"), isAdmin))
      .for("no key update");
    if (!user) throw new AppError("not_found");

    if (input.removeTwoStep && (await deleteTwoStep(tx, user.id))) {
      await endSessions(tx, user.id);
      await writeAuditEvent(tx, {
        organizationId: user.organizationId,
        event: "auth.two-step-removed",
        actor: { type: "system" },
        target: { type: "user", id: user.id },
        details: {},
      });
      await createNotice(tx, user, "two_step_removed", input.emailEnabled);
    }
    const link = await createLink(tx, {
      user,
      purpose: "reset",
      delivery: "command",
      actor: { type: "system" },
    });
    await createNotice(tx, user, "reset_link_created", input.emailEnabled);
    return link;
  });
}

export async function countPeopleWithoutTwoStep(
  tx: Transaction,
  organizationId: string,
): Promise<number> {
  const [row] = await tx
    .select({ total: count() })
    .from(users)
    .leftJoin(
      twoStepCredentials,
      and(eq(twoStepCredentials.userId, users.id), isNotNull(twoStepCredentials.confirmedAt)),
    )
    .where(
      and(
        eq(users.organizationId, organizationId),
        eq(users.status, "active"),
        isNull(twoStepCredentials.id),
      ),
    );
  return row.total;
}
