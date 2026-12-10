import { and, eq, gt, isNull, ne, sql, type SQL } from "drizzle-orm";

import type { Database } from "@/db";
import { users, userSessions } from "@/db/schema";
import type { Transaction } from "@/infrastructure/transactions/with-transaction";

import { createToken, hashToken } from "./secrets";
import { RETENTION } from "@/infrastructure/retention";

export const SESSION_MAX_DAYS = 30;
const now = sql`clock_timestamp()`;

/** Not ended, within 30 days of sign-in and 7 days of last use. */
export function liveSession(): SQL | undefined {
  return and(
    isNull(userSessions.endedAt),
    gt(userSessions.expiresAt, now),
    gt(userSessions.lastUsedAt, sql`${now} - interval '7 days'`),
  );
}

export async function createSession(
  tx: Transaction,
  user: { id: string; organizationId: string },
): Promise<string> {
  const { token, tokenHash } = createToken();
  await tx.insert(userSessions).values({
    organizationId: user.organizationId,
    userId: user.id,
    tokenHash,
    expiresAt: sql`${now} + make_interval(days => ${SESSION_MAX_DAYS})`,
  });
  return token;
}

/** The live session for a token, if its user is active. Records use at most every 5 minutes. */
export async function resolveSession(
  database: Database,
  token: string,
): Promise<{ userId: string; sessionId: string } | undefined> {
  const [row] = await database
    .select({
      userId: users.id,
      sessionId: userSessions.id,
      stale: sql<boolean>`${userSessions.lastUsedAt} < ${now} - interval '5 minutes'`,
    })
    .from(userSessions)
    .innerJoin(users, eq(users.id, userSessions.userId))
    .where(
      and(eq(userSessions.tokenHash, hashToken(token)), eq(users.status, "active"), liveSession()),
    );
  if (!row) return undefined;

  if (row.stale) {
    await database
      .update(userSessions)
      .set({ lastUsedAt: now })
      .where(and(eq(userSessions.id, row.sessionId), liveSession()));
  }
  return { userId: row.userId, sessionId: row.sessionId };
}

export async function endSessions(
  tx: Transaction,
  userId: string,
  options: { exceptSessionId?: string; onlySessionId?: string } = {},
): Promise<number> {
  const ended = await tx
    .update(userSessions)
    .set({ endedAt: now })
    .where(
      and(
        eq(userSessions.userId, userId),
        isNull(userSessions.endedAt),
        options.exceptSessionId ? ne(userSessions.id, options.exceptSessionId) : undefined,
        options.onlySessionId ? eq(userSessions.id, options.onlySessionId) : undefined,
      ),
    )
    .returning({ id: userSessions.id });
  return ended.length;
}

/** Deletes sessions that ended or expired more than 30 days ago. */
export async function deleteOldSessions(database: Database): Promise<void> {
  await database
    .delete(userSessions)
    .where(
      sql`least(${userSessions.endedAt}, ${userSessions.expiresAt}) < ${now} - make_interval(days => ${RETENTION.endedSessionDays})`,
    );
}
