import { and, eq, gt, isNull, sql } from "drizzle-orm";

import type { Database } from "@/db";
import { accountLinks, users } from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import { withTransaction, type Transaction } from "@/infrastructure/transactions/with-transaction";
import { writeAuditEvent, type AuditActor } from "@/modules/auditing/write-audit-event";

import { createNotice } from "./account-events";
import { hashPassword } from "./password-hash";
import { assertPasswordAllowed } from "./password-rules";
import { createToken, hashToken } from "./secrets";
import { endSessions } from "./sessions";

export type LinkPurpose = "invitation" | "reset";
export type LinkDelivery = "email" | "shown" | "command";

const now = sql`clock_timestamp()`;

/** Invitations last 7 days, emailed resets 1 hour and other resets 24 hours. */
export function linkHours(purpose: LinkPurpose, delivery: LinkDelivery): number {
  if (purpose === "invitation") return 7 * 24;
  return delivery === "email" ? 1 : 24;
}

export function linkPath(purpose: LinkPurpose, token: string): string {
  // In the fragment, so it stays out of server logs and referrer headers.
  return `${purpose === "invitation" ? "/invitation" : "/reset/complete"}#${token}`;
}

export async function cancelLinks(
  tx: Transaction,
  userId: string,
  purpose?: LinkPurpose,
): Promise<void> {
  await tx
    .update(accountLinks)
    .set({ cancelledAt: now })
    .where(
      and(
        eq(accountLinks.userId, userId),
        isNull(accountLinks.usedAt),
        isNull(accountLinks.cancelledAt),
        purpose ? eq(accountLinks.purpose, purpose) : undefined,
      ),
    );
}

/** Makes a link and cancels the previous one of its kind. Returns the link's path. */
export async function createLink(
  tx: Transaction,
  input: {
    user: { id: string; organizationId: string };
    purpose: LinkPurpose;
    delivery: LinkDelivery;
    actor: AuditActor;
    requestId?: string;
  },
): Promise<string> {
  const { user, purpose, delivery, actor } = input;
  // Makes simultaneous links for one user take turns.
  await tx
    .select({ id: users.id })
    .from(users)
    .where(eq(users.id, user.id))
    .for("no key update");
  await cancelLinks(tx, user.id, purpose);

  const { token, tokenHash } = createToken();
  await tx.insert(accountLinks).values({
    organizationId: user.organizationId,
    userId: user.id,
    purpose,
    tokenHash,
    createdByUserId: actor.type === "user" ? actor.userId : null,
    expiresAt: sql`${now} + make_interval(hours => ${linkHours(purpose, delivery)})`,
  });
  await writeAuditEvent(tx, {
    organizationId: user.organizationId,
    event: "users.link-created",
    actor,
    target: { type: "user", id: user.id },
    details: { purpose, delivery },
    requestId: input.requestId,
  });
  return linkPath(purpose, token);
}

async function findOpenLink(
  executor: Database | Transaction,
  purpose: LinkPurpose,
  token: string,
) {
  const [row] = await executor
    .select({ linkId: accountLinks.id, user: users })
    .from(accountLinks)
    .innerJoin(users, eq(users.id, accountLinks.userId))
    .where(
      and(
        eq(accountLinks.tokenHash, hashToken(token)),
        eq(accountLinks.purpose, purpose),
        eq(users.status, purpose === "invitation" ? "invited" : "active"),
        isNull(accountLinks.usedAt),
        isNull(accountLinks.cancelledAt),
        gt(accountLinks.expiresAt, now),
      ),
    );
  return row;
}

/** Uses an invitation or reset link to set a password. A link works once. */
export async function completeLink(
  database: Database,
  input: {
    purpose: LinkPurpose;
    token: string;
    password: string;
    emailEnabled: boolean;
    requestId: string;
  },
): Promise<void> {
  // Checked first, so hashing needs a valid link, and again in the transaction.
  const found = await findOpenLink(database, input.purpose, input.token);
  if (!found) throw new AppError("not_found");
  assertPasswordAllowed(input.password, found.user);
  const passwordHash = await hashPassword(input.password);

  await withTransaction(database, async (tx) => {
    await tx
      .select({ id: users.id })
      .from(users)
      .where(eq(users.id, found.user.id))
      .for("no key update");
    const current = await findOpenLink(tx, input.purpose, input.token);
    if (!current) throw new AppError("not_found");

    const { user, linkId } = current;
    await tx.update(accountLinks).set({ usedAt: now }).where(eq(accountLinks.id, linkId));
    await cancelLinks(tx, user.id);
    await tx
      .update(users)
      .set({
        status: "active",
        passwordHash,
        failedAttempts: 0,
        lockCount: 0,
        lockedUntil: null,
        version: sql`${users.version} + 1`,
      })
      .where(eq(users.id, user.id));
    await endSessions(tx, user.id);
    await writeAuditEvent(tx, {
      organizationId: user.organizationId,
      event: input.purpose === "invitation" ? "users.invitation-accepted" : "auth.password-reset",
      actor: { type: "user", userId: user.id },
      target: { type: "user", id: user.id },
      details: {},
      requestId: input.requestId,
    });
    if (input.purpose === "reset") {
      await createNotice(tx, user, "password_reset", input.emailEnabled);
    }
  });
}
