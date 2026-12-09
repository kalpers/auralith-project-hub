import { and, asc, count, desc, eq, inArray, isNull, sql } from "drizzle-orm";

import type { Database } from "@/db";
import {
  accountNotices,
  outboxEvents,
  twoStepRecoveryCodes,
  users,
  userSessions,
} from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import { withTransaction, type Transaction } from "@/infrastructure/transactions/with-transaction";
import type { AuditEventName } from "@/modules/auditing/audit-event-definitions";
import { writeAuditEvent } from "@/modules/auditing/write-audit-event";
import { photoPath } from "@/modules/home/home-rules";
import { requireUser, type Actor, type AuthorizedUser } from "@/modules/permissions/authorize";

import { requestEmail } from "./account-events";
import { cancelLinks } from "./account-links";
import { hashPassword } from "./password-hash";
import { assertPasswordAllowed } from "./password-rules";
import { endSessions, liveSession } from "./sessions";
import { checkCurrentPassword, normalizeEmail } from "./sign-in";
import {
  consumeCode,
  deleteTwoStep,
  replaceRecoveryCodes,
  saveUnconfirmedSecret,
} from "./two-step";

type SimpleEvent =
  | "auth.signed-out"
  | "auth.sessions-ended"
  | "auth.password-changed"
  | "auth.two-step-enabled"
  | "auth.two-step-removed"
  | "auth.recovery-codes-replaced"
  | "users.name-changed";

async function audit(
  tx: Transaction,
  user: AuthorizedUser,
  event: SimpleEvent & AuditEventName,
  actor: Actor,
): Promise<void> {
  await writeAuditEvent(tx, {
    organizationId: user.organizationId,
    event,
    actor: { type: "user", userId: user.id },
    target: { type: "user", id: user.id },
    details: {},
    requestId: actor.requestId,
  });
}

/** Authorizes, then checks the current password. Runs before the command's own transaction. */
async function confirmPassword(
  database: Database,
  actor: Actor | null,
  password: string,
  allowWithoutTwoStep: boolean,
): Promise<Actor> {
  await withTransaction(database, (tx) => requireUser(tx, actor, { allowWithoutTwoStep }));
  if (!actor) throw new AppError("unauthenticated");
  if (!(await checkCurrentPassword(database, actor.userId, password, actor.requestId))) {
    throw new AppError("validation_failed");
  }
  return actor;
}

export async function getMyAccount(database: Database, actor: Actor | null) {
  return withTransaction(database, async (tx) => {
    const user = await requireUser(tx, actor, { allowWithoutTwoStep: true });
    const sessions = await tx
      .select({
        id: userSessions.id,
        createdAt: userSessions.createdAt,
        lastUsedAt: userSessions.lastUsedAt,
      })
      .from(userSessions)
      .where(and(eq(userSessions.userId, user.id), liveSession()))
      .orderBy(desc(userSessions.lastUsedAt));
    const [codes] = await tx
      .select({ unused: count() })
      .from(twoStepRecoveryCodes)
      .where(and(eq(twoStepRecoveryCodes.userId, user.id), isNull(twoStepRecoveryCodes.usedAt)));
    const notices = await tx
      .select({
        id: accountNotices.id,
        kind: accountNotices.kind,
        createdAt: accountNotices.createdAt,
      })
      .from(accountNotices)
      .where(and(eq(accountNotices.userId, user.id), isNull(accountNotices.dismissedAt)))
      .orderBy(asc(accountNotices.createdAt));
    const [shown] = await tx
      .select({ appearance: users.appearance, title: users.title, photoChangedAt: users.photoChangedAt })
      .from(users)
      .where(eq(users.id, user.id));

    return {
      id: user.id,
      name: user.name,
      email: user.email,
      hasTwoStep: user.hasTwoStep,
      mustSetUpTwoStep: user.mustSetUpTwoStep,
      permissions: [...user.permissions],
      appearance: shown.appearance,
      title: shown.title,
      photo: shown.photoChangedAt ? photoPath(user.id, shown.photoChangedAt) : null,
      unusedRecoveryCodes: codes.unused,
      notices,
      sessions: sessions.map((session) => ({
        ...session,
        current: session.id === actor?.sessionId,
      })),
    };
  });
}

export const APPEARANCES = ["system", "light", "dark"] as const;
export type Appearance = (typeof APPEARANCES)[number];

/**
 * Light or dark mode, or the device's choice (Phase 3, D2). A display choice, so not audited and
 * without a version bump that would conflict with an admin's change to the account (D17). Allowed
 * during two-step setup, whose screen has the same top bar (D18).
 */
export async function setMyAppearance(
  database: Database,
  actor: Actor | null,
  appearance: Appearance,
): Promise<void> {
  if (!APPEARANCES.includes(appearance)) throw new AppError("validation_failed");
  await withTransaction(database, async (tx) => {
    const user = await requireUser(tx, actor, { allowWithoutTwoStep: true });
    await tx.update(users).set({ appearance }).where(eq(users.id, user.id));
  });
}

/**
 * The caller's own appearance, or the device's choice for anyone without an active account and a
 * live session (D18). Never throws for that, because every screen, signed in or not, asks for it.
 */
export async function getMyAppearance(database: Database, actor: Actor | null): Promise<Appearance> {
  if (!actor) return "system";
  const [row] = await database
    .select({ appearance: users.appearance })
    .from(users)
    .innerJoin(userSessions, eq(userSessions.userId, users.id))
    .where(
      and(
        eq(users.id, actor.userId),
        eq(users.status, "active"),
        eq(userSessions.id, actor.sessionId),
        liveSession(),
      ),
    );
  return row?.appearance ?? "system";
}

export async function changeMyName(
  database: Database,
  actor: Actor | null,
  name: string,
): Promise<void> {
  await withTransaction(database, async (tx) => {
    const user = await requireUser(tx, actor, { lock: true });
    await tx
      .update(users)
      .set({ name, version: sql`${users.version} + 1` })
      .where(eq(users.id, user.id));
    await audit(tx, user, "users.name-changed", actor!);
  });
}

export async function changeMyPassword(
  database: Database,
  actor: Actor | null,
  input: { currentPassword: string; newPassword: string },
): Promise<void> {
  const confirmed = await confirmPassword(database, actor, input.currentPassword, false);
  const passwordHash = await hashPassword(input.newPassword);

  await withTransaction(database, async (tx) => {
    const user = await requireUser(tx, confirmed, { lock: true });
    assertPasswordAllowed(input.newPassword, user);
    await tx
      .update(users)
      .set({ passwordHash, version: sql`${users.version} + 1` })
      .where(eq(users.id, user.id));
    await endSessions(tx, user.id, { exceptSessionId: confirmed.sessionId });
    await cancelLinks(tx, user.id);
    await audit(tx, user, "auth.password-changed", confirmed);
  });
}

export async function startTwoStep(
  database: Database,
  actor: Actor | null,
  currentPassword: string,
): Promise<{ secret: string; uri: string }> {
  const confirmed = await confirmPassword(database, actor, currentPassword, true);
  return withTransaction(database, async (tx) => {
    const user = await requireUser(tx, confirmed, { allowWithoutTwoStep: true, lock: true });
    if (user.hasTwoStep) throw new AppError("conflict");
    return saveUnconfirmedSecret(tx, user);
  });
}

/** Puts two-step sign-in in force and returns the recovery codes, shown once. */
export async function confirmTwoStep(
  database: Database,
  actor: Actor | null,
  code: string,
): Promise<string[]> {
  return withTransaction(database, async (tx) => {
    const user = await requireUser(tx, actor, { allowWithoutTwoStep: true, lock: true });
    if (!(await consumeCode(tx, user.id, code, "unconfirmed"))) {
      throw new AppError("validation_failed");
    }
    const codes = await replaceRecoveryCodes(tx, user);
    await audit(tx, user, "auth.two-step-enabled", actor!);
    return codes;
  });
}

export async function renewRecoveryCodes(
  database: Database,
  actor: Actor | null,
  currentPassword: string,
): Promise<string[]> {
  const confirmed = await confirmPassword(database, actor, currentPassword, false);
  return withTransaction(database, async (tx) => {
    const user = await requireUser(tx, confirmed, { lock: true });
    if (!user.hasTwoStep) throw new AppError("conflict");
    const codes = await replaceRecoveryCodes(tx, user);
    await audit(tx, user, "auth.recovery-codes-replaced", confirmed);
    return codes;
  });
}

/** Someone who turns two-step off while it is required must set it up again to continue. */
export async function removeMyTwoStep(
  database: Database,
  actor: Actor | null,
  currentPassword: string,
): Promise<void> {
  const confirmed = await confirmPassword(database, actor, currentPassword, false);
  await withTransaction(database, async (tx) => {
    const user = await requireUser(tx, confirmed, { lock: true });
    if (!(await deleteTwoStep(tx, user.id))) throw new AppError("conflict");
    await endSessions(tx, user.id, { exceptSessionId: confirmed.sessionId });
    await audit(tx, user, "auth.two-step-removed", confirmed);
  });
}

export async function endMySession(
  database: Database,
  actor: Actor | null,
  sessionId: string,
): Promise<void> {
  await withTransaction(database, async (tx) => {
    const user = await requireUser(tx, actor, { allowWithoutTwoStep: true });
    const ended = await endSessions(tx, user.id, { onlySessionId: sessionId });
    if (ended === 0) throw new AppError("not_found");
    await audit(
      tx,
      user,
      sessionId === actor!.sessionId ? "auth.signed-out" : "auth.sessions-ended",
      actor!,
    );
  });
}

export async function endMyOtherSessions(database: Database, actor: Actor | null): Promise<void> {
  await withTransaction(database, async (tx) => {
    const user = await requireUser(tx, actor, { allowWithoutTwoStep: true });
    await endSessions(tx, user.id, { exceptSessionId: actor!.sessionId });
    await audit(tx, user, "auth.sessions-ended", actor!);
  });
}

export async function dismissNotice(
  database: Database,
  actor: Actor | null,
  noticeId: string,
): Promise<void> {
  await withTransaction(database, async (tx) => {
    const user = await requireUser(tx, actor, { allowWithoutTwoStep: true });
    const dismissed = await tx
      .update(accountNotices)
      .set({ dismissedAt: sql`clock_timestamp()` })
      .where(
        and(
          eq(accountNotices.id, noticeId),
          eq(accountNotices.userId, user.id),
          isNull(accountNotices.dismissedAt),
        ),
      )
      .returning({ id: accountNotices.id });
    if (dismissed.length === 0) throw new AppError("not_found");
  });
}

/** Public. Does nothing visible whether or not the account exists. At most one every 5 minutes. */
export async function requestReset(
  database: Database,
  input: { email: string; emailEnabled: boolean; requestId: string },
): Promise<void> {
  if (!input.emailEnabled) return;
  await withTransaction(database, async (tx) => {
    const [user] = await tx
      .select()
      .from(users)
      .where(and(eq(users.email, normalizeEmail(input.email)), eq(users.status, "active")))
      .for("no key update");
    if (!user) return;

    const [recent] = await tx
      .select({ id: outboxEvents.id })
      .from(outboxEvents)
      .where(
        and(
          eq(outboxEvents.event, "account.reset-requested"),
          inArray(outboxEvents.status, ["pending", "processing", "delivered"]),
          sql`${outboxEvents.payload}->>'userId' = ${user.id}`,
          sql`${outboxEvents.createdAt} > clock_timestamp() - interval '5 minutes'`,
        ),
      )
      .limit(1);
    if (recent) return;

    await requestEmail(tx, "account.reset-requested", user);
    await writeAuditEvent(tx, {
      organizationId: user.organizationId,
      event: "auth.reset-requested",
      actor: { type: "system" },
      target: { type: "user", id: user.id },
      details: {},
      requestId: input.requestId,
    });
  });
}
