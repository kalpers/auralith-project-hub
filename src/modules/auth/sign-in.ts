import { and, eq, isNotNull, sql } from "drizzle-orm";

import type { Database } from "@/db";
import { twoStepCredentials, users } from "@/db/schema";
import { withTransaction, type Transaction } from "@/infrastructure/transactions/with-transaction";
import type { AuditDetails, AuditEventName } from "@/modules/auditing/audit-event-definitions";
import { writeAuditEvent } from "@/modules/auditing/write-audit-event";

import { lockMinutes, MAX_FAILURES } from "./lockout";
import { verifyPassword } from "./password-hash";
import { createSession } from "./sessions";
import { consumeCode, consumeRecoveryCode } from "./two-step";

const now = sql`clock_timestamp()`;

type Reservation = { user: typeof users.$inferSelect; setLock: boolean };

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * Counts an attempt before the password is checked, so simultaneous guesses can't exceed the
 * limit. Refused while locked. A correct sign-in clears the count.
 */
async function reserveAttempt(
  tx: Transaction,
  userId: string,
): Promise<Reservation | undefined> {
  const [row] = await tx
    .select({
      user: users,
      locked: sql<boolean>`coalesce(${users.lockedUntil} > ${now}, false)`,
    })
    .from(users)
    .where(eq(users.id, userId))
    .for("no key update");
  if (!row || row.locked) return undefined;

  const failedAttempts = row.user.failedAttempts + 1;
  const setLock = failedAttempts >= MAX_FAILURES;
  const lockCount = row.user.lockCount + (setLock ? 1 : 0);
  await tx
    .update(users)
    .set({
      failedAttempts: setLock ? 0 : failedAttempts,
      lockCount,
      lockedUntil: setLock
        ? sql`${now} + make_interval(mins => ${lockMinutes(lockCount)})`
        : null,
    })
    .where(eq(users.id, userId));
  return { user: row.user, setLock };
}

/** Takes back one reservation, when the password was right but the sign-in isn't finished. */
async function releaseAttempt(tx: Transaction, { user, setLock }: Reservation): Promise<void> {
  await tx
    .update(users)
    .set(
      setLock
        ? { failedAttempts: MAX_FAILURES - 1, lockCount: user.lockCount, lockedUntil: null }
        : { failedAttempts: sql`greatest(${users.failedAttempts} - 1, 0)` },
    )
    .where(eq(users.id, user.id));
}

async function clearAttempts(tx: Transaction, userId: string): Promise<void> {
  await tx
    .update(users)
    .set({ failedAttempts: 0, lockCount: 0, lockedUntil: null })
    .where(eq(users.id, userId));
}

async function audit<E extends AuditEventName>(
  tx: Transaction,
  user: { id: string; organizationId: string },
  event: E,
  details: AuditDetails<E>,
  requestId: string,
  byUser: boolean,
): Promise<void> {
  await writeAuditEvent(tx, {
    organizationId: user.organizationId,
    event,
    // A failed attempt isn't known to be the user.
    actor: byUser ? { type: "user", userId: user.id } : { type: "system" },
    target: { type: "user", id: user.id },
    details,
    requestId,
  });
}

async function recordFailure(
  tx: Transaction,
  reservation: Reservation,
  reason: "password" | "code",
  requestId: string,
): Promise<void> {
  await audit(tx, reservation.user, "auth.sign-in-failed", { reason }, requestId, false);
  if (reservation.setLock) await audit(tx, reservation.user, "auth.locked", {}, requestId, false);
}

/**
 * Checks the current password of a signed-in user, with the same limit as sign-in.
 * Runs before the command's own transaction.
 */
export async function checkCurrentPassword(
  database: Database,
  userId: string,
  password: string,
  requestId: string,
): Promise<boolean> {
  const reservation = await withTransaction(database, (tx) => reserveAttempt(tx, userId));
  const correct = await verifyPassword(password, reservation?.user.passwordHash ?? null);
  if (!reservation) return false;
  await withTransaction(database, (tx) =>
    correct ? releaseAttempt(tx, reservation) : recordFailure(tx, reservation, "password", requestId),
  );
  return correct;
}

export type SignInResult =
  | { status: "signed-in"; userId: string; sessionToken: string }
  | { status: "code-needed" }
  | { status: "refused" };

/**
 * Every refusal looks the same: wrong password, unknown address, locked or not active. The
 * password is always hashed, so they also take similar time.
 */
export async function signIn(
  database: Database,
  input: { email: string; password: string; code?: string; requestId: string },
): Promise<SignInResult> {
  const { requestId } = input;
  const [known] = await database
    .select({ id: users.id, status: users.status })
    .from(users)
    .where(eq(users.email, normalizeEmail(input.email)));
  const reservation =
    known?.status === "active"
      ? await withTransaction(database, (tx) => reserveAttempt(tx, known.id))
      : undefined;

  const correct = await verifyPassword(input.password, reservation?.user.passwordHash ?? null);

  // Not audited: the lock already was, and repeated attempts would fill the audit log.
  if (!reservation) return { status: "refused" };

  return withTransaction(database, async (tx): Promise<SignInResult> => {
    const [current] = await tx
      .select()
      .from(users)
      .where(eq(users.id, reservation.user.id))
      .for("no key update");
    // The password or status may have changed while hashing.
    const unchanged =
      current?.status === "active" && current.passwordHash === reservation.user.passwordHash;
    if (!correct || !unchanged) {
      await recordFailure(tx, reservation, "password", requestId);
      return { status: "refused" };
    }

    const [twoStep] = await tx
      .select({ id: twoStepCredentials.id })
      .from(twoStepCredentials)
      .where(
        and(eq(twoStepCredentials.userId, current.id), isNotNull(twoStepCredentials.confirmedAt)),
      );
    let used: "none" | "code" | "recovery-code" = "none";
    if (twoStep) {
      const code = input.code?.trim();
      if (!code) {
        await releaseAttempt(tx, reservation);
        return { status: "code-needed" };
      }
      if (await consumeCode(tx, current.id, code, "confirmed")) used = "code";
      else if (await consumeRecoveryCode(tx, current.id, code)) used = "recovery-code";
      else {
        await recordFailure(tx, reservation, "code", requestId);
        return { status: "refused" };
      }
    }

    await clearAttempts(tx, current.id);
    const sessionToken = await createSession(tx, current);
    await audit(tx, current, "auth.signed-in", { twoStep: used }, requestId, true);
    return { status: "signed-in", userId: current.id, sessionToken };
  });
}
