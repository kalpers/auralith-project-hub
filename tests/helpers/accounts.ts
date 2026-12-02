import { randomUUID } from "node:crypto";

import { and, eq } from "drizzle-orm";

import { getDatabase } from "../../src/db";
import {
  auditEvents,
  organizationRoleAssignments,
  organizations,
  users,
} from "../../src/db/schema";
import { withTransaction } from "../../src/infrastructure/transactions/with-transaction";
import { hashPassword } from "../../src/modules/auth/password-hash";
import { createSession, resolveSession } from "../../src/modules/auth/sessions";
import {
  consumeCode,
  replaceRecoveryCodes,
  saveUnconfirmedSecret,
} from "../../src/modules/auth/two-step";
import type { Actor } from "../../src/modules/permissions/authorize";
import { getTestOrganizationId } from "./organization";
import { currentCode } from "./two-step-code";

export const PASSWORD = "correct horse battery";
let passwordHash: string | undefined;

export async function createUser(
  options: { status?: "invited" | "active" | "deactivated"; admin?: boolean; name?: string } = {},
) {
  passwordHash ??= await hashPassword(PASSWORD);
  const organizationId = await getTestOrganizationId();
  const status = options.status ?? "active";
  const [user] = await getDatabase()
    .insert(users)
    .values({
      organizationId,
      email: `${randomUUID()}@example.com`,
      name: options.name ?? "Test Person",
      status,
      passwordHash: status === "invited" ? null : passwordHash,
    })
    .returning();
  if (options.admin) {
    await getDatabase()
      .insert(organizationRoleAssignments)
      .values({ organizationId, userId: user.id, role: "admin" });
  }
  return { ...user, email: user.email! };
}

export async function startSession(user: { id: string; organizationId: string }) {
  const token = await withTransaction(getDatabase(), (tx) => createSession(tx, user));
  return token;
}

export async function actorFor(user: { id: string; organizationId: string }): Promise<Actor> {
  const live = await resolveSession(getDatabase(), await startSession(user));
  if (!live) throw new Error("No live session");
  return { ...live, requestId: randomUUID() };
}

/** Turns two-step on. The code from the previous 30 seconds is used up, not the current one. */
export async function enableTwoStep(user: typeof users.$inferSelect) {
  return withTransaction(getDatabase(), async (tx) => {
    const { secret } = await saveUnconfirmedSecret(tx, user);
    if (!(await consumeCode(tx, user.id, currentCode(secret, -30_000), "unconfirmed"))) {
      throw new Error("Could not confirm");
    }
    return { secret, recoveryCodes: await replaceRecoveryCodes(tx, user) };
  });
}

export async function loadUser(id: string) {
  return (await getDatabase().select().from(users).where(eq(users.id, id)))[0];
}

export async function auditOf(targetId: string): Promise<string[]> {
  const rows = await getDatabase()
    .select({ event: auditEvents.event })
    .from(auditEvents)
    .where(and(eq(auditEvents.targetId, targetId)))
    .orderBy(auditEvents.occurredAt);
  return rows.map((row) => row.event);
}

export async function setRequireTwoStep(requireTwoStep: boolean): Promise<void> {
  await getDatabase().update(organizations).set({ requireTwoStep });
}

/** Removes every admin, so a test controls who is one. */
export async function clearAdmins(): Promise<void> {
  await getDatabase().delete(organizationRoleAssignments);
}
