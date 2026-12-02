import { and, eq, sql } from "drizzle-orm";
import type { z } from "zod";

import { backgroundJobs } from "@/db/schema";
import type { Transaction } from "@/infrastructure/transactions/with-transaction";

import { jobKindFor, parseJobValue, type JobKinds } from "./job-definitions";

/**
 * Queues a job in the caller's transaction, so it starts only if the command commits. The caller
 * has already checked the person may start it (D16). Returns its ID.
 */
export async function queueJob<K extends JobKinds, N extends keyof K & string>(
  tx: Transaction,
  kinds: K,
  job: {
    organizationId: string;
    kind: N;
    input: z.infer<K[N]["input"]>;
    requestedByUserId: string | null;
    totalCount?: number;
  },
): Promise<string> {
  const input = parseJobValue(jobKindFor(kinds, job.kind).input, job.input, "invalid_input");
  const [row] = await tx
    .insert(backgroundJobs)
    .values({
      organizationId: job.organizationId,
      kind: job.kind,
      input,
      requestedByUserId: job.requestedByUserId,
      totalCount: job.totalCount,
    })
    .returning({ id: backgroundJobs.id });
  return row.id;
}

/**
 * Cancels a waiting job at once, or asks a running one to stop after its current batch. Batches
 * already done stay done. Returns whether the job was still unfinished. The caller authorizes.
 */
export async function cancelJob(tx: Transaction, jobId: string): Promise<boolean> {
  const now = sql`clock_timestamp()`;
  const [waiting] = await tx
    .update(backgroundJobs)
    .set({ status: "cancelled", cancelRequestedAt: now, finishedAt: now })
    .where(and(eq(backgroundJobs.id, jobId), eq(backgroundJobs.status, "queued")))
    .returning({ id: backgroundJobs.id });
  if (waiting) return true;

  const [running] = await tx
    .update(backgroundJobs)
    .set({ cancelRequestedAt: sql`coalesce(${backgroundJobs.cancelRequestedAt}, ${now})` })
    .where(and(eq(backgroundJobs.id, jobId), eq(backgroundJobs.status, "running")))
    .returning({ id: backgroundJobs.id });
  return running !== undefined;
}
