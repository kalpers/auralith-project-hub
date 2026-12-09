import { and, eq, isNotNull } from "drizzle-orm";

import {
  organizationRoleAssignments,
  organizations,
  twoStepCredentials,
  users,
  userSessions,
} from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import type { Transaction } from "@/infrastructure/transactions/with-transaction";
import { liveSession } from "@/modules/auth/sessions";

import {
  permissionsForRoles,
  type OrganizationPermission,
} from "./organization-permissions";

/** Who a request says it is. Nothing is allowed until it is checked in the transaction. */
export type Actor = {
  userId: string;
  sessionId: string;
  requestId: string;
  /**
   * Set only by a background job acting for the person who started it (Phase 19 D15): the person
   * must still be active, with all their permissions checked, but the session they started it from
   * may have ended. Never built from a request.
   */
  viaJob?: true;
};

export type AuthorizedUser = {
  id: string;
  organizationId: string;
  email: string | null;
  name: string;
  passwordHash: string | null;
  hasTwoStep: boolean;
  mustSetUpTwoStep: boolean;
  permissions: Set<OrganizationPermission>;
};

/** Loads the current state of the actor. Throws unless they are active with a live session. */
async function loadActor(
  tx: Transaction,
  actor: Actor | null,
  lock: "share" | "no key update" | undefined,
): Promise<AuthorizedUser> {
  if (!actor) throw new AppError("unauthenticated");

  const query = tx.select().from(users).where(eq(users.id, actor.userId)).$dynamic();
  const [user] = lock ? await query.for(lock) : await query;
  if (user?.status !== "active") throw new AppError("unauthenticated");

  if (!actor.viaJob) {
    const [session] = await tx
      .select({ id: userSessions.id })
      .from(userSessions)
      .where(
        and(eq(userSessions.id, actor.sessionId), eq(userSessions.userId, user.id), liveSession()),
      );
    if (!session) throw new AppError("unauthenticated");
  }

  const [organization] = await tx
    .select({ requireTwoStep: organizations.requireTwoStep })
    .from(organizations)
    .where(eq(organizations.id, user.organizationId));
  const [twoStep] = await tx
    .select({ id: twoStepCredentials.id })
    .from(twoStepCredentials)
    .where(
      and(eq(twoStepCredentials.userId, user.id), isNotNull(twoStepCredentials.confirmedAt)),
    );
  const roles = await tx
    .select({ role: organizationRoleAssignments.role })
    .from(organizationRoleAssignments)
    .where(eq(organizationRoleAssignments.userId, user.id));

  return {
    id: user.id,
    organizationId: user.organizationId,
    email: user.email,
    name: user.name,
    passwordHash: user.passwordHash,
    hasTwoStep: Boolean(twoStep),
    mustSetUpTwoStep: organization.requireTwoStep && !twoStep,
    permissions: permissionsForRoles(roles.map(({ role }) => role)),
  };
}

/**
 * For actions on the actor's own account. Someone who must set up two-step sign-in is refused
 * unless the action is part of setting it up or signing out.
 */
export async function requireUser(
  tx: Transaction,
  actor: Actor | null,
  options: { allowWithoutTwoStep?: boolean; lock?: boolean } = {},
): Promise<AuthorizedUser> {
  const user = await loadActor(tx, actor, options.lock ? "no key update" : undefined);
  if (user.mustSetUpTwoStep && !options.allowWithoutTwoStep) throw new AppError("forbidden");
  return user;
}

/** For everything else in the organization. Holds the actor's state until the transaction ends. */
export async function requirePermission(
  tx: Transaction,
  actor: Actor | null,
  permission: OrganizationPermission,
): Promise<AuthorizedUser> {
  const user = await loadActor(tx, actor, "share");
  if (user.mustSetUpTwoStep || !user.permissions.has(permission)) throw new AppError("forbidden");
  return user;
}
