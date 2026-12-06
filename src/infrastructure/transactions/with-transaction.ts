import { AsyncLocalStorage } from "node:async_hooks";
import { setTimeout as delay } from "node:timers/promises";

import type { Database } from "@/db";

type DrizzleTransaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

/** An open transaction. A plain Database doesn't satisfy this type, and it can't be nested. */
export type Transaction = Omit<DrizzleTransaction, "transaction">;

const MAX_ATTEMPTS = 3;
const RETRYABLE = new Set(["40001", "40P01"]); // serialization failure, deadlock

const current = new AsyncLocalStorage<{ active: boolean }>();

export function assertNotInTransaction(): void {
  if (current.getStore()?.active) {
    throw new Error("Not allowed inside a transaction");
  }
}

function isRetryable(error: unknown): boolean {
  let cause = error;
  for (let depth = 0; depth < 5 && cause instanceof Error; depth += 1) {
    if (RETRYABLE.has(String((cause as { code?: unknown }).code))) return true;
    cause = cause.cause;
  }
  return false;
}

/**
 * Runs work in a savepoint of the caller's transaction: if it throws, only its own changes roll
 * back and the error is passed on. For a job that applies one batch item by item (Phase 14 D27).
 */
export async function withSavepoint<T>(tx: Transaction, work: (savepoint: Transaction) => Promise<T>): Promise<T> {
  return (tx as DrizzleTransaction).transaction((savepoint) => work(savepoint));
}

/**
 * Runs work in one read committed transaction, retrying serialization failures and deadlocks.
 * Work may run more than once, so it must make no network calls or other outside changes.
 */
export async function withTransaction<T>(
  database: Database,
  work: (tx: Transaction) => Promise<T>,
): Promise<T> {
  assertNotInTransaction();

  for (let attempt = 1; ; attempt += 1) {
    const state = { active: true };
    try {
      return await current.run(state, () =>
        database.transaction((tx) => work(tx), { isolationLevel: "read committed" }),
      );
    } catch (error) {
      if (attempt >= MAX_ATTEMPTS || !isRetryable(error)) throw error;
    } finally {
      state.active = false;
    }
    await delay(Math.random() * 50 * attempt);
  }
}
