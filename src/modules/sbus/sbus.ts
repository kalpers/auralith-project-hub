import { and, asc, count, eq, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";

import type { Database } from "@/db";
import {
  accountLinks,
  groupMemberships,
  groups,
  organizationRoleAssignments,
  projectRoleGrants,
  projects,
  sbuMemberships,
  sbus,
  users,
} from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import { updateVersioned } from "@/infrastructure/transactions/update-versioned";
import { withTransaction, type Transaction } from "@/infrastructure/transactions/with-transaction";
import type { AuditDetails, AuditEventName } from "@/modules/auditing/audit-event-definitions";
import { writeAuditEvent } from "@/modules/auditing/write-audit-event";
import { createNotice, requestEmail } from "@/modules/auth/account-events";
import { createLink } from "@/modules/auth/account-links";
import { requirePermission, requireUser, type Actor } from "@/modules/permissions/authorize";
import type { ProjectRole } from "@/modules/permissions/project-permissions";
import {
  getSbuPermissions,
  requireSbuPermission,
  sbusWith,
  type AuthorizedSbu,
} from "@/modules/permissions/sbu-access";

type Delivery = "email" | "shown";
type Role = "member" | "admin";
type SbuRow = typeof sbus.$inferSelect;
type UserRow = typeof users.$inferSelect;

type SbuEvent = Extract<AuditEventName, `sbus.${string}`>;

async function audit<E extends SbuEvent>(
  tx: Transaction,
  actor: Actor,
  sbu: SbuRow,
  event: E,
  details: AuditDetails<E>,
): Promise<void> {
  await writeAuditEvent(tx, {
    organizationId: sbu.organizationId,
    event,
    actor: { type: "user", userId: actor.userId },
    target: { type: "sbu", id: sbu.id },
    sbuId: sbu.id,
    details,
    requestId: actor.requestId,
  });
}

/** Every active person sees SBU names, for sharing (Phase 4 D1). */
export async function listSbus(database: Database, actor: Actor | null) {
  return withTransaction(database, async (tx) => {
    const user = await requireUser(tx, actor);
    return tx
      .select({
        id: sbus.id,
        name: sbus.name,
        mayCreateProject: sql<boolean>`${sbus.id} in ${sbusWith(user, "sbu.create-project")}`,
      })
      .from(sbus)
      .where(eq(sbus.organizationId, user.organizationId))
      .orderBy(asc(sql`lower(${sbus.name})`));
  });
}

/** The name is visible to everyone. Permissions say what else the actor may load. */
export async function getSbu(database: Database, actor: Actor | null, sbuId: string) {
  return withTransaction(database, async (tx) => {
    const user = await requireUser(tx, actor);
    const [sbu] = await tx
      .select({ id: sbus.id, name: sbus.name, version: sbus.version })
      .from(sbus)
      .where(and(eq(sbus.id, sbuId), eq(sbus.organizationId, user.organizationId)));
    if (!sbu) throw new AppError("not_found");
    return { ...sbu, permissions: [...(await getSbuPermissions(tx, user, sbu.id))] };
  });
}

/** Only organization admins create SBUs (Phase 4 C1). */
export async function createSbu(
  database: Database,
  actor: Actor | null,
  name: string,
): Promise<string> {
  return withTransaction(database, async (tx) => {
    const { organizationId } = await requirePermission(tx, actor, "sbus.manage");
    const [sbu] = await tx
      .insert(sbus)
      .values({ organizationId, name })
      .onConflictDoNothing()
      .returning();
    if (!sbu) throw new AppError("conflict");
    await audit(tx, actor!, sbu, "sbus.created", {});
    return sbu.id;
  });
}

export async function renameSbu(
  database: Database,
  actor: Actor | null,
  input: { sbuId: string; name: string; expectedVersion: number },
): Promise<void> {
  await withTransaction(database, async (tx) => {
    const { sbu } = await requireSbuPermission(tx, actor, input.sbuId, "sbu.manage-settings", {
      lock: true,
    });
    const [taken] = await tx
      .select({ id: sbus.id })
      .from(sbus)
      .where(
        and(
          eq(sbus.organizationId, sbu.organizationId),
          ne(sbus.id, sbu.id),
          sql`lower(${sbus.name}) = lower(${input.name})`,
        ),
      );
    if (taken) throw new AppError("conflict");
    await updateVersioned(
      tx,
      sbus,
      { id: sbu.id, expectedVersion: input.expectedVersion },
      { name: input.name },
    );
    await audit(tx, actor!, sbu, "sbus.renamed", {});
  });
}

export async function listSbuMembers(database: Database, actor: Actor | null, sbuId: string) {
  return withTransaction(database, async (tx) => {
    await requireSbuPermission(tx, actor, sbuId, "sbu.view-members");
    return tx
      .select({
        userId: users.id,
        name: users.name,
        email: users.email,
        status: users.status,
        role: sbuMemberships.role,
      })
      .from(sbuMemberships)
      .innerJoin(users, eq(users.id, sbuMemberships.userId))
      .where(eq(sbuMemberships.sbuId, sbuId))
      .orderBy(asc(sql`lower(${users.name})`), asc(users.id));
  });
}

/** Tells an SBU's other admins that an organization admin gave themselves access (Phase 4 C2). */
async function recordSelfGrant(
  tx: Transaction,
  actor: Actor,
  { sbu, permissions }: AuthorizedSbu,
  role: Role,
  emailEnabled: boolean,
): Promise<void> {
  // An SBU admin changing their own role gains nothing.
  if (permissions.has("sbu.create-project")) return;
  await audit(tx, actor, sbu, "sbus.access-self-granted", { role });
  const admins = await tx
    .select({ id: users.id, organizationId: users.organizationId })
    .from(sbuMemberships)
    .innerJoin(users, eq(users.id, sbuMemberships.userId))
    .where(
      and(
        eq(sbuMemberships.sbuId, sbu.id),
        eq(sbuMemberships.role, "admin"),
        eq(users.status, "active"),
        ne(users.id, actor.userId),
      ),
    );
  for (const admin of admins) await createNotice(tx, admin, "admin_self_granted", emailEnabled);
}

/** Cancels invitation links someone may be holding, because the account now opens more (D7). */
async function cancelHandedLinks(tx: Transaction, userId: string): Promise<void> {
  await tx
    .update(accountLinks)
    .set({ cancelledAt: sql`clock_timestamp()` })
    .where(
      and(
        eq(accountLinks.userId, userId),
        eq(accountLinks.purpose, "invitation"),
        isNotNull(accountLinks.createdByUserId),
        isNull(accountLinks.usedAt),
        isNull(accountLinks.cancelledAt),
      ),
    );
}

async function deliverInvitation(
  tx: Transaction,
  actor: Actor,
  user: UserRow,
  delivery: Delivery,
  emailEnabled: boolean,
): Promise<string | undefined> {
  if (delivery === "email") {
    if (!emailEnabled) throw new AppError("conflict");
    await requestEmail(tx, "account.invitation-requested", user);
    return undefined;
  }
  return createLink(tx, {
    user,
    purpose: "invitation",
    delivery,
    actor: { type: "user", userId: actor.userId },
    requestId: actor.requestId,
  });
}

export type AddResult = { outcome: "added" | "invited"; link?: string };

/**
 * Adds someone by email address (D6). A new address is invited. Someone already invited elsewhere
 * joins when they accept.
 */
export async function addSbuMember(
  database: Database,
  actor: Actor | null,
  input: {
    sbuId: string;
    email: string;
    name: string;
    delivery: Delivery;
    emailEnabled: boolean;
  },
): Promise<AddResult> {
  return withTransaction(database, async (tx) => {
    const authorized = await requireSbuPermission(tx, actor, input.sbuId, "sbu.manage-members", {
      lock: true,
    });
    const { sbu } = authorized;

    const [invited] = await tx
      .insert(users)
      .values({ organizationId: sbu.organizationId, email: input.email, name: input.name })
      .onConflictDoNothing({ target: users.email })
      .returning();
    const [user] = invited
      ? [invited]
      : await tx
          .select()
          .from(users)
          .where(eq(users.email, input.email))
          .for("no key update");
    if (!user || (user.status !== "active" && user.status !== "invited")) {
      throw new AppError("conflict");
    }

    const [added] = await tx
      .insert(sbuMemberships)
      .values({ organizationId: sbu.organizationId, sbuId: sbu.id, userId: user.id })
      .onConflictDoNothing()
      .returning({ id: sbuMemberships.id });
    if (!added) throw new AppError("conflict");
    await audit(tx, actor!, sbu, "sbus.member-added", { userId: user.id });
    if (user.id === actor!.userId) {
      await recordSelfGrant(tx, actor!, authorized, "member", input.emailEnabled);
    }

    if (!invited) {
      if (user.status === "invited") await cancelHandedLinks(tx, user.id);
      return { outcome: "added" };
    }
    await writeAuditEvent(tx, {
      organizationId: sbu.organizationId,
      event: "users.invited",
      actor: { type: "user", userId: actor!.userId },
      target: { type: "user", id: user.id },
      sbuId: sbu.id,
      details: {},
      requestId: actor!.requestId,
    });
    const link = await deliverInvitation(tx, actor!, user, input.delivery, input.emailEnabled);
    return { outcome: "invited", link };
  });
}

async function loadMember(tx: Transaction, sbuId: string, userId: string) {
  const [user] = await tx.select().from(users).where(eq(users.id, userId)).for("no key update");
  const [membership] = await tx
    .select()
    .from(sbuMemberships)
    .where(and(eq(sbuMemberships.sbuId, sbuId), eq(sbuMemberships.userId, userId)));
  if (!user || !membership) throw new AppError("not_found");
  return { user, membership };
}

/**
 * Only for an invited person with no access beyond this SBU. Otherwise one SBU's admin could take
 * over an account that opens another's projects (D7).
 */
export async function renewSbuInvitation(
  database: Database,
  actor: Actor | null,
  input: { sbuId: string; userId: string; delivery: Delivery; emailEnabled: boolean },
): Promise<{ link?: string }> {
  return withTransaction(database, async (tx) => {
    await requireSbuPermission(tx, actor, input.sbuId, "sbu.manage-members", { lock: true });
    const { user } = await loadMember(tx, input.sbuId, input.userId);
    if (user.status !== "invited") throw new AppError("conflict");

    const [other] = await tx
      .select({ id: users.id })
      .from(users)
      .where(
        and(
          eq(users.id, user.id),
          or(
            sql`exists (select 1 from ${sbuMemberships} m where m.user_id = ${user.id} and m.sbu_id <> ${input.sbuId})`,
            sql`exists (select 1 from ${groupMemberships} m where m.user_id = ${user.id})`,
            sql`exists (select 1 from ${organizationRoleAssignments} r where r.user_id = ${user.id})`,
            sql`exists (select 1 from ${projectRoleGrants} g where g.user_id = ${user.id})`,
          ),
        ),
      );
    if (other) throw new AppError("conflict");
    return {
      link: await deliverInvitation(tx, actor!, user, input.delivery, input.emailEnabled),
    };
  });
}

/** An SBU admin can't remove the last active admin. An organization admin can (D5). */
async function assertAdminRemains(
  tx: Transaction,
  { sbu, user }: AuthorizedSbu,
  userId: string,
): Promise<void> {
  if (user.permissions.has("sbus.manage")) return;
  const [others] = await tx
    .select({ total: count() })
    .from(sbuMemberships)
    .innerJoin(users, eq(users.id, sbuMemberships.userId))
    .where(
      and(
        eq(sbuMemberships.sbuId, sbu.id),
        eq(sbuMemberships.role, "admin"),
        eq(users.status, "active"),
        ne(users.id, userId),
      ),
    );
  if (others.total === 0) throw new AppError("conflict");
}

export async function setSbuRole(
  database: Database,
  actor: Actor | null,
  input: { sbuId: string; userId: string; role: Role; emailEnabled: boolean },
): Promise<void> {
  await withTransaction(database, async (tx) => {
    const authorized = await requireSbuPermission(tx, actor, input.sbuId, "sbu.manage-members", {
      lock: true,
    });
    const { user, membership } = await loadMember(tx, input.sbuId, input.userId);
    if (membership.role === input.role) throw new AppError("conflict");
    if (input.role === "admin" && user.status !== "active") throw new AppError("conflict");
    if (input.role === "member") await assertAdminRemains(tx, authorized, user.id);

    await tx
      .update(sbuMemberships)
      .set({ role: input.role })
      .where(eq(sbuMemberships.id, membership.id));
    await audit(
      tx,
      actor!,
      authorized.sbu,
      input.role === "admin" ? "sbus.admin-added" : "sbus.admin-removed",
      { userId: user.id },
    );
    if (input.role === "admin" && user.id === actor!.userId) {
      await recordSelfGrant(tx, actor!, authorized, "admin", input.emailEnabled);
    }
  });
}

/** Ends access through the SBU and its groups at once (12.8, D3, D4). */
export async function removeSbuMember(
  database: Database,
  actor: Actor | null,
  input: { sbuId: string; userId: string },
): Promise<void> {
  await withTransaction(database, async (tx) => {
    const authorized = await requireSbuPermission(tx, actor, input.sbuId, "sbu.manage-members", {
      lock: true,
    });
    const { sbu } = authorized;
    const { user, membership } = await loadMember(tx, sbu.id, input.userId);
    if (membership.role === "admin") {
      await assertAdminRemains(tx, authorized, user.id);
      await audit(tx, actor!, sbu, "sbus.admin-removed", { userId: user.id });
    }
    await tx.delete(sbuMemberships).where(eq(sbuMemberships.id, membership.id));

    const left = await tx
      .delete(groupMemberships)
      .where(
        and(
          eq(groupMemberships.userId, user.id),
          inArray(
            groupMemberships.groupId,
            tx.select({ id: groups.id }).from(groups).where(eq(groups.sbuId, sbu.id)),
          ),
        ),
      )
      .returning({ groupId: groupMemberships.groupId });
    for (const { groupId } of left) {
      await writeAuditEvent(tx, {
        organizationId: sbu.organizationId,
        event: "groups.member-removed",
        actor: { type: "user", userId: actor!.userId },
        target: { type: "group", id: groupId },
        sbuId: sbu.id,
        details: { userId: user.id },
        requestId: actor!.requestId,
      });
    }
    await audit(tx, actor!, sbu, "sbus.member-removed", { userId: user.id });
  });
}

export type RemainingGrant = {
  projectId: string;
  projectKey: string;
  projectName: string;
  through: "direct" | "organization group";
  groupName: string | null;
  role: ProjectRole;
};

/** What a person still holds on this SBU's projects other than through the SBU (12.8, D4). */
export async function reviewSbuAccess(
  database: Database,
  actor: Actor | null,
  input: { sbuId: string; userId: string },
): Promise<{ name: string; isMember: boolean; grants: RemainingGrant[] }> {
  return withTransaction(database, async (tx) => {
    const { sbu } = await requireSbuPermission(tx, actor, input.sbuId, "sbu.review-access");
    const grants = await tx
      .select({
        projectId: projects.id,
        projectKey: projects.key,
        projectName: projects.name,
        groupName: groups.name,
        role: projectRoleGrants.role,
      })
      .from(projectRoleGrants)
      .innerJoin(projects, eq(projects.id, projectRoleGrants.projectId))
      .leftJoin(groups, eq(groups.id, projectRoleGrants.groupId))
      .leftJoin(
        groupMemberships,
        and(eq(groupMemberships.groupId, groups.id), eq(groupMemberships.userId, input.userId)),
      )
      .where(
        and(
          eq(projects.sbuId, sbu.id),
          or(
            eq(projectRoleGrants.userId, input.userId),
            and(isNull(groups.sbuId), isNotNull(groupMemberships.id)),
          ),
        ),
      )
      .orderBy(asc(sql`lower(${projects.name})`), asc(projects.id));
    const [person] = await tx
      .select({ name: users.name, membershipId: sbuMemberships.id })
      .from(users)
      .leftJoin(
        sbuMemberships,
        and(eq(sbuMemberships.userId, users.id), eq(sbuMemberships.sbuId, sbu.id)),
      )
      .where(and(eq(users.id, input.userId), eq(users.organizationId, sbu.organizationId)));
    // Someone with no connection to this SBU is not shown.
    if (!person || (!person.membershipId && grants.length === 0)) throw new AppError("not_found");

    return {
      name: person.name,
      isMember: Boolean(person.membershipId),
      grants: grants.map((grant) => ({
        ...grant,
        through: grant.groupName === null ? ("direct" as const) : ("organization group" as const),
      })),
    };
  });
}
