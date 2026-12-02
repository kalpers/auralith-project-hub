import { z } from "zod";

import type { Transaction } from "@/infrastructure/transactions/with-transaction";

type Json = Record<string, unknown>;

export type JobStepContext<I extends Json, C extends Json> = {
  /** The batch's own transaction. Work, cursor and counts commit together. */
  tx: Transaction;
  jobId: string;
  organizationId: string;
  /** Steps recheck this person's access to every item they touch (D16). Null for system jobs. */
  requestedByUserId: string | null;
  input: I;
  /** Null for the first batch. */
  cursor: C | null;
};

export type JobStepOutcome<C extends Json, R extends Json> = {
  /** Items changed in this batch, and items left alone (for example, no longer allowed). */
  processed: number;
  skipped?: number;
  /** The whole job's size, once known. */
  total?: number;
} & ({ done: false; cursor: C } | { done: true; result: R });

/**
 * One kind of job. Its step does one batch of database work and must make no network calls,
 * since a batch can run again after a deadlock or a crash.
 */
export type JobKind<I extends Json, C extends Json, R extends Json> = {
  input: z.ZodType<I>;
  cursor: z.ZodType<C>;
  /** IDs and counts only, never titles, descriptions or comments. */
  result: z.ZodType<R>;
  step: (context: JobStepContext<I, C>) => Promise<JobStepOutcome<C, R>>;
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- each kind has its own shapes
export type JobKinds = Record<string, JobKind<any, any, any>>;

/** Infers a kind's types from its schemas. */
export function defineJobKind<I extends Json, C extends Json, R extends Json>(
  kind: JobKind<I, C, R>,
): JobKind<I, C, R> {
  return kind;
}

/** A stored job that can never run: an unknown kind, or input, cursor or result that fail their schema. */
export class InvalidJobError extends Error {
  constructor(readonly code: "unknown_kind" | "invalid_input" | "invalid_cursor" | "invalid_result") {
    super(code);
    this.name = "InvalidJobError";
  }
}

export function jobKindFor(kinds: JobKinds, kind: string): JobKinds[string] {
  if (!Object.hasOwn(kinds, kind)) throw new InvalidJobError("unknown_kind");
  return kinds[kind];
}

export function parseJobValue<T>(
  schema: z.ZodType<T>,
  value: unknown,
  code: "invalid_input" | "invalid_cursor" | "invalid_result",
): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new InvalidJobError(code);
  return parsed.data;
}

export const JOB_LEASE_SECONDS = 300;
export const MAX_BATCH_ATTEMPTS = 5;

/** 10 seconds, doubling after each failed attempt at a batch, up to 10 minutes. */
export function jobRetryDelaySeconds(attempts: number): number {
  return Math.min(10 * 2 ** (attempts - 1), 600);
}
