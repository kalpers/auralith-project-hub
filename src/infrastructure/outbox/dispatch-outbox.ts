import { and, asc, eq, gte, inArray, lt, lte, sql } from "drizzle-orm";
import { z } from "zod";

import type { Database } from "@/db";
import { outboxEvents } from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import { logger } from "@/infrastructure/logging/logger";
import { assertNotInTransaction, withTransaction } from "@/infrastructure/transactions/with-transaction";

import { parseOutboxPayload, type OutboxDefinitions } from "./outbox-definitions";
import { LEASE_SECONDS, MAX_DELIVERY_ATTEMPTS, retryDelaySeconds } from "./retry-policy";
import { RETENTION } from "@/infrastructure/retention";

export type OutboxDelivery = {
  /** The same on every attempt, so a handler can recognize a repeat. */
  eventId: string;
  organizationId: string;
  payload: Record<string, unknown>;
  /** Aborts before the lease expires. Handlers pass it to their network calls. */
  signal: AbortSignal;
};

/** Handlers recheck access before sending, and tolerate repeats. */
export type OutboxHandlers = Record<string, (delivery: OutboxDelivery) => Promise<void>>;

export type ClaimedEvent = {
  id: string;
  organizationId: string;
  event: string;
  payload: Record<string, unknown>;
  attempts: number;
  leaseToken: string;
};

const now = sql`clock_timestamp()`;
const secondsFromNow = (seconds: number) =>
  sql`clock_timestamp() + make_interval(secs => ${seconds})`;
const noLease = { leaseToken: null, leaseExpiresAt: null };

/** Leases the next due event, of these if given, taking over an expired lease. */
export async function claimNextEvent(
  database: Database,
  events?: string[],
): Promise<ClaimedEvent | undefined> {
  return withTransaction(database, async (tx) => {
    const wanted = events ? inArray(outboxEvents.event, events) : undefined;
    const expired = and(
      wanted,
      eq(outboxEvents.status, "processing"),
      lte(outboxEvents.leaseExpiresAt, now),
    );

    // A delivery that crashed on its last attempt is not tried again.
    await tx
      .update(outboxEvents)
      .set({ status: "failed", lastErrorCode: "lease_expired", ...noLease })
      .where(and(expired, gte(outboxEvents.attempts, MAX_DELIVERY_ATTEMPTS)));

    // Two lookups, not one with OR: each walks the (status, available_at) index, where the OR made
    // PostgreSQL scan and sort the whole table on every claim (Phase 21 load test). Expired leases
    // first: they are few, and a crashed delivery shouldn't wait behind a backlog.
    const next = (where: ReturnType<typeof and>) =>
      tx
        .select({ id: outboxEvents.id })
        .from(outboxEvents)
        .where(where)
        .orderBy(asc(outboxEvents.availableAt))
        .limit(1)
        .for("update", { skipLocked: true });
    const [retaken] = await next(and(expired, lt(outboxEvents.attempts, MAX_DELIVERY_ATTEMPTS)));
    const due =
      retaken ?? (await next(and(wanted, eq(outboxEvents.status, "pending"), lte(outboxEvents.availableAt, now))))[0];
    if (!due) return undefined;

    const leaseToken = crypto.randomUUID();
    const [claimed] = await tx
      .update(outboxEvents)
      .set({
        status: "processing",
        attempts: sql`${outboxEvents.attempts} + 1`,
        leaseToken,
        leaseExpiresAt: secondsFromNow(LEASE_SECONDS),
      })
      .where(eq(outboxEvents.id, due.id))
      .returning();
    return { ...claimed, leaseToken };
  });
}

/** Records a result only while the caller's lease is in place. Returns whether it did. */
export async function recordResult(
  database: Database,
  claimed: ClaimedEvent,
  result: { delivered: true } | { delivered: false; errorCode: string; retry: boolean },
): Promise<boolean> {
  const values = result.delivered
    ? { status: "delivered" as const, deliveredAt: now, lastErrorCode: null }
    : result.retry && claimed.attempts < MAX_DELIVERY_ATTEMPTS
      ? {
          status: "pending" as const,
          availableAt: secondsFromNow(retryDelaySeconds(claimed.attempts)),
          lastErrorCode: result.errorCode,
        }
      : { status: "failed" as const, lastErrorCode: result.errorCode };

  const rows = await database
    .update(outboxEvents)
    .set({ ...values, ...noLease })
    .where(and(eq(outboxEvents.id, claimed.id), eq(outboxEvents.leaseToken, claimed.leaseToken)))
    .returning({ id: outboxEvents.id });
  return rows.length === 1;
}

function failureFor(error: unknown) {
  // An invalid stored payload can't become valid, so it isn't retried.
  if (error instanceof z.ZodError) return { errorCode: "invalid_payload", retry: false };
  return { errorCode: error instanceof AppError ? error.code : "handler_error", retry: true };
}

async function deliver(
  claimed: ClaimedEvent,
  definitions: OutboxDefinitions,
  handlers: OutboxHandlers,
): Promise<void> {
  const payload = parseOutboxPayload(definitions, claimed.event, claimed.payload);
  if (!Object.hasOwn(handlers, claimed.event)) throw new Error("No handler for outbox event");

  try {
    await handlers[claimed.event]({
      eventId: claimed.id,
      organizationId: claimed.organizationId,
      payload,
      // Four fifths of the lease, in milliseconds.
      signal: AbortSignal.timeout(LEASE_SECONDS * 800),
    });
  } catch (error) {
    // Only the payload check above may count as an invalid payload.
    throw error instanceof z.ZodError ? new Error("Handler failed", { cause: error }) : error;
  }
}

/**
 * Delivers due events one at a time, outside any transaction. Returns how many it attempted. Giving
 * events leaves the others waiting.
 */
export async function dispatchOutbox(
  database: Database,
  definitions: OutboxDefinitions,
  handlers: OutboxHandlers,
  options: { limit?: number; events?: string[] } = {},
): Promise<number> {
  const { limit = 50, events } = options;
  assertNotInTransaction();

  for (let count = 0; count < limit; count += 1) {
    const claimed = await claimNextEvent(database, events);
    if (!claimed) return count;

    try {
      await deliver(claimed, definitions, handlers);
    } catch (error) {
      logger.error("Outbox delivery failed", { event: claimed.event, eventId: claimed.id, error });
      await recordResult(database, claimed, { delivered: false, ...failureFor(error) });
      continue;
    }
    await recordResult(database, claimed, { delivered: true });
  }
  return limit;
}

/** Deletes events delivered more than 30 days ago. Failed events are kept. */
export async function deleteOldDeliveredEvents(database: Database): Promise<void> {
  await database
    .delete(outboxEvents)
    .where(
      and(
        eq(outboxEvents.status, "delivered"),
        sql`${outboxEvents.deliveredAt} < ${now} - make_interval(days => ${RETENTION.deliveredEventDays})`,
      ),
    );
}
