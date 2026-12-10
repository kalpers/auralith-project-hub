import { and, asc, eq, gte, inArray, lt, lte, or, sql } from "drizzle-orm";

import type { Database } from "@/db";
import { backgroundJobs } from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import { logger } from "@/infrastructure/logging/logger";
import { assertNotInTransaction, withTransaction } from "@/infrastructure/transactions/with-transaction";

import {
  InvalidJobError,
  JOB_LEASE_SECONDS,
  jobKindFor,
  jobRetryDelaySeconds,
  MAX_BATCH_ATTEMPTS,
  parseJobValue,
  type JobKinds,
} from "./job-definitions";
import { RETENTION } from "@/infrastructure/retention";

export type ClaimedJob = { id: string; kind: string; leaseToken: string };

/** What a batch ended in. `lost` means another runner took the job over, so nothing was saved. */
export type BatchOutcome = "continue" | "succeeded" | "cancelled" | "lost";

/** How long, and how many batches, one runner keeps a job before letting others have a turn. */
export type JobSlice = { maxBatches?: number; maxMilliseconds?: number };

const now = sql`clock_timestamp()`;
const secondsFromNow = (seconds: number) => sql`clock_timestamp() + make_interval(secs => ${seconds})`;
const noLease = { leaseToken: null, leaseExpiresAt: null };

/**
 * Leases the next due job, of these kinds if given, taking over an expired lease. A takeover
 * counts as a failed attempt, so a batch that keeps crashing the process ends as failed.
 */
export async function claimNextJob(database: Database, kinds?: string[]): Promise<ClaimedJob | undefined> {
  return withTransaction(database, async (tx) => {
    const wanted = kinds ? inArray(backgroundJobs.kind, kinds) : undefined;
    const expired = and(wanted, eq(backgroundJobs.status, "running"), lte(backgroundJobs.leaseExpiresAt, now));

    await tx
      .update(backgroundJobs)
      .set({ status: "failed", lastErrorCode: "lease_expired", finishedAt: now, ...noLease })
      .where(and(expired, gte(backgroundJobs.attempts, MAX_BATCH_ATTEMPTS - 1)));

    const [due] = await tx
      .select({ id: backgroundJobs.id, status: backgroundJobs.status })
      .from(backgroundJobs)
      .where(
        or(
          and(wanted, eq(backgroundJobs.status, "queued"), lte(backgroundJobs.availableAt, now)),
          and(expired, lt(backgroundJobs.attempts, MAX_BATCH_ATTEMPTS - 1)),
        ),
      )
      .orderBy(asc(backgroundJobs.availableAt))
      .limit(1)
      .for("update", { skipLocked: true });
    if (!due) return undefined;

    const leaseToken = crypto.randomUUID();
    const [claimed] = await tx
      .update(backgroundJobs)
      .set({
        status: "running",
        leaseToken,
        leaseExpiresAt: secondsFromNow(JOB_LEASE_SECONDS),
        startedAt: sql`coalesce(${backgroundJobs.startedAt}, ${now})`,
        ...(due.status === "running" && {
          attempts: sql`${backgroundJobs.attempts} + 1`,
          lastErrorCode: "lease_expired",
        }),
      })
      .where(eq(backgroundJobs.id, due.id))
      .returning({ id: backgroundJobs.id, kind: backgroundJobs.kind });
    return { ...claimed, leaseToken };
  });
}

/**
 * Runs one batch in one transaction. The step's work, the new cursor and the counts commit
 * together, and only while the caller still holds the lease.
 */
export async function runBatch(database: Database, kinds: JobKinds, claimed: ClaimedJob): Promise<BatchOutcome> {
  return withTransaction(database, async (tx) => {
    const [job] = await tx
      .select()
      .from(backgroundJobs)
      .where(and(eq(backgroundJobs.id, claimed.id), eq(backgroundJobs.leaseToken, claimed.leaseToken)))
      .for("update");
    if (!job) return "lost";

    if (job.cancelRequestedAt) {
      await tx
        .update(backgroundJobs)
        .set({ status: "cancelled", finishedAt: now, ...noLease })
        .where(eq(backgroundJobs.id, job.id));
      return "cancelled";
    }

    const kind = jobKindFor(kinds, job.kind);
    const input = parseJobValue(kind.input, job.input, "invalid_input");
    const cursor = job.cursor === null ? null : parseJobValue(kind.cursor, job.cursor, "invalid_cursor");

    let outcome;
    try {
      outcome = await kind.step({
        tx,
        jobId: job.id,
        organizationId: job.organizationId,
        requestedByUserId: job.requestedByUserId,
        input,
        cursor,
      });
    } catch (error) {
      // Only the stored values above can make a job invalid; a step's own error is retried.
      throw error instanceof InvalidJobError ? new Error("Job step failed", { cause: error }) : error;
    }

    const counts = {
      processedCount: sql`${backgroundJobs.processedCount} + ${outcome.processed}`,
      skippedCount: sql`${backgroundJobs.skippedCount} + ${outcome.skipped ?? 0}`,
      ...(outcome.total !== undefined && { totalCount: outcome.total }),
      attempts: 0,
      lastErrorCode: null,
    };

    if (outcome.done) {
      const result = parseJobValue(kind.result, outcome.result, "invalid_result");
      await tx
        .update(backgroundJobs)
        .set({ ...counts, status: "succeeded", result, finishedAt: now, ...noLease })
        .where(eq(backgroundJobs.id, job.id));
      return "succeeded";
    }

    await tx
      .update(backgroundJobs)
      .set({
        ...counts,
        cursor: parseJobValue(kind.cursor, outcome.cursor, "invalid_cursor"),
        leaseExpiresAt: secondsFromNow(JOB_LEASE_SECONDS),
      })
      .where(eq(backgroundJobs.id, job.id));
    return "continue";
  });
}

/**
 * Records a failed batch, only while the caller holds the lease. The job waits and tries the batch
 * again, or fails once it has tried too often or can never run. Earlier batches stay done.
 */
export async function recordBatchFailure(
  database: Database,
  claimed: ClaimedJob,
  failure: { errorCode: string; retry: boolean },
): Promise<void> {
  await withTransaction(database, async (tx) => {
    const [job] = await tx
      .select({ attempts: backgroundJobs.attempts })
      .from(backgroundJobs)
      .where(and(eq(backgroundJobs.id, claimed.id), eq(backgroundJobs.leaseToken, claimed.leaseToken)))
      .for("update");
    if (!job) return;

    const attempts = job.attempts + 1;
    const values =
      failure.retry && attempts < MAX_BATCH_ATTEMPTS
        ? { status: "queued" as const, availableAt: secondsFromNow(jobRetryDelaySeconds(attempts)) }
        : { status: "failed" as const, finishedAt: now };
    await tx
      .update(backgroundJobs)
      .set({ ...values, attempts, lastErrorCode: failure.errorCode, ...noLease })
      .where(eq(backgroundJobs.id, claimed.id));
  });
}

/** Lets other jobs have a turn. The job waits at the back of the queue with its cursor kept. */
async function releaseJob(database: Database, claimed: ClaimedJob): Promise<void> {
  await database
    .update(backgroundJobs)
    .set({ status: "queued", availableAt: now, ...noLease })
    .where(and(eq(backgroundJobs.id, claimed.id), eq(backgroundJobs.leaseToken, claimed.leaseToken)));
}

function failureFor(error: unknown): { errorCode: string; retry: boolean } {
  if (error instanceof InvalidJobError) return { errorCode: error.code, retry: false };
  return { errorCode: error instanceof AppError ? error.code : "step_error", retry: true };
}

/** Runs batches of one claimed job until it finishes, fails, or uses up its slice. */
export async function runClaimedJob(
  database: Database,
  kinds: JobKinds,
  claimed: ClaimedJob,
  slice: JobSlice = {},
): Promise<void> {
  const { maxBatches = 20, maxMilliseconds = 10_000 } = slice;
  const deadline = Date.now() + maxMilliseconds;

  for (let batch = 0; batch < maxBatches && Date.now() < deadline; batch += 1) {
    let outcome: BatchOutcome;
    try {
      outcome = await runBatch(database, kinds, claimed);
    } catch (error) {
      logger.error("Background job batch failed", { jobId: claimed.id, kind: claimed.kind, error });
      await recordBatchFailure(database, claimed, failureFor(error));
      return;
    }
    if (outcome !== "continue") return;
  }
  await releaseJob(database, claimed);
}

/**
 * Runs due jobs one at a time, outside any transaction, giving each a slice before moving on.
 * Returns how many it claimed. Giving kinds leaves the others waiting.
 */
export async function runJobs(
  database: Database,
  kinds: JobKinds,
  options: { limit?: number; kinds?: string[] } & JobSlice = {},
): Promise<number> {
  const { limit = 10, kinds: wanted, ...slice } = options;
  assertNotInTransaction();

  for (let count = 0; count < limit; count += 1) {
    const claimed = await claimNextJob(database, wanted);
    if (!claimed) return count;
    await runClaimedJob(database, kinds, claimed, slice);
  }
  return limit;
}

/** Deletes jobs that succeeded or were cancelled more than 30 days ago. Failed jobs are kept. */
export async function deleteOldFinishedJobs(database: Database): Promise<void> {
  await database
    .delete(backgroundJobs)
    .where(
      and(
        inArray(backgroundJobs.status, ["succeeded", "cancelled"]),
        sql`${backgroundJobs.finishedAt} < ${now} - make_interval(days => ${RETENTION.finishedJobDays})`,
      ),
    );
}
