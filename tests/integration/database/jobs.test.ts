import { setTimeout as delay } from "node:timers/promises";

import { eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { z } from "zod";

import { getDatabase } from "@/db";
import { backgroundJobs } from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import { defineJobKind, MAX_BATCH_ATTEMPTS } from "@/infrastructure/jobs/job-definitions";
import { cancelJob, queueJob } from "@/infrastructure/jobs/queue-job";
import {
  claimNextJob,
  deleteOldFinishedJobs,
  runBatch,
  runJobs,
} from "@/infrastructure/jobs/run-jobs";
import { withTransaction } from "@/infrastructure/transactions/with-transaction";

import { getTestOrganizationId } from "../../helpers/organization";
import { ownerDb } from "../../helpers/owner-database";

// Each step marks the next rows of a test table, so double or missed work shows in their counts.
const noHook = async () => {};
const hooks: {
  /** Runs inside the batch's transaction, after its rows were marked. */
  afterMark: (after: number) => Promise<void>;
  steps: { jobId: string; transactionId: string }[];
} = { afterMark: noHook, steps: [] };

const kinds = {
  "test.mark": defineJobKind({
    input: z.strictObject({ from: z.int(), to: z.int(), batch: z.int().positive() }),
    cursor: z.strictObject({ after: z.int() }),
    result: z.strictObject({ last: z.int() }),
    step: async ({ tx, jobId, input, cursor }) => {
      const after = cursor?.after ?? input.from - 1;
      const [{ id: transactionId }] = await tx.execute<{ id: string }>(sql`select txid_current()::text as id`);
      hooks.steps.push({ jobId, transactionId });
      const rows = await tx.execute<{ n: number }>(sql`
        update job_test_items set marks = marks + 1
        where n in (select n from job_test_items where n > ${after} and n <= ${input.to} order by n limit ${input.batch})
        returning n`);
      await hooks.afterMark(after);
      const last = Math.max(after, ...rows.map((row) => row.n));
      if (rows.length < input.batch || last >= input.to) {
        return { done: true, processed: rows.length, total: input.to - input.from + 1, result: { last } };
      }
      return { done: false, processed: rows.length, cursor: { after: last } };
    },
  }),
};

let organizationId: string;
const database = () => getDatabase();

beforeAll(async () => {
  organizationId = await getTestOrganizationId();
  const [{ role }] = await database().execute<{ role: string }>(sql`select current_user as role`);
  // Only the owner can create a table, as only migrations should (D5).
  await ownerDb().execute(sql`create table job_test_items (n int primary key, marks int not null default 0)`);
  await ownerDb().execute(sql`grant select, insert, update, delete on job_test_items to ${sql.identifier(role)}`);
});

afterAll(async () => {
  await ownerDb().execute(sql`drop table if exists job_test_items`);
});

beforeEach(async () => {
  hooks.afterMark = noHook;
  hooks.steps = [];
  await database().delete(backgroundJobs);
  await database().execute(sql`delete from job_test_items`);
  await database().execute(sql`insert into job_test_items (n) select generate_series(1, 1000)`);
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

const queue = (input = { from: 1, to: 1000, batch: 100 }) =>
  withTransaction(database(), (tx) =>
    queueJob(tx, kinds, { organizationId, kind: "test.mark", input, requestedByUserId: null }),
  );
const load = async (id: string) =>
  (await database().select().from(backgroundJobs).where(eq(backgroundJobs.id, id)))[0];
const change = (id: string, values: object) =>
  database().update(backgroundJobs).set(values).where(eq(backgroundJobs.id, id));
const past = sql`clock_timestamp() - interval '1 second'`;
const marks = async () =>
  (await database().execute<{ marks: number; count: number }>(
    sql`select marks, count(*)::int as count from job_test_items group by marks order by marks`,
  )).map(({ marks: value, count }) => [value, count]);
const run = (options = {}) => runJobs(database(), kinds, { maxMilliseconds: 60_000, maxBatches: 100, ...options });

it("runs a job of 1,000 rows in batches, one transaction each", async () => {
  const id = await queue();
  expect(await run()).toBe(1);

  expect(await marks()).toEqual([[1, 1000]]);
  expect(hooks.steps).toHaveLength(10);
  expect(new Set(hooks.steps.map((step) => step.transactionId)).size).toBe(10);
  expect(await load(id)).toMatchObject({
    status: "succeeded",
    processedCount: 1000,
    skippedCount: 0,
    totalCount: 1000,
    result: { last: 1000 },
    leaseToken: null,
    attempts: 0,
  });
  expect((await load(id)).finishedAt).toBeInstanceOf(Date);
  expect(await run()).toBe(0);
});

it("keeps a job queued in a transaction that rolls back from ever running", async () => {
  await expect(
    withTransaction(database(), async (tx) => {
      await queueJob(tx, kinds, {
        organizationId,
        kind: "test.mark",
        input: { from: 1, to: 10, batch: 5 },
        requestedByUserId: null,
      });
      throw new Error("stop");
    }),
  ).rejects.toThrow("stop");
  expect(await run()).toBe(0);
});

it("refuses to queue invalid input", async () => {
  await expect(queue({ from: 1, to: 10, batch: 0 })).rejects.toThrow("invalid_input");
});

it("resumes after a crash from the saved cursor, doing no row twice and missing none", async () => {
  const id = await queue();
  const old = (await claimNextJob(database()))!;
  expect(await runBatch(database(), kinds, old)).toBe("continue");
  expect(await runBatch(database(), kinds, old)).toBe("continue");

  // The process dies. Its lease runs out, and another runner takes over.
  await change(id, { leaseExpiresAt: past });
  const current = (await claimNextJob(database()))!;
  expect(current.leaseToken).not.toBe(old.leaseToken);
  expect(await load(id)).toMatchObject({ attempts: 1, cursor: { after: 200 }, processedCount: 200 });

  // The old runner wakes up: it can't save anything.
  expect(await runBatch(database(), kinds, old)).toBe("lost");
  expect(await marks()).toEqual([
    [0, 800],
    [1, 200],
  ]);

  expect(await runBatch(database(), kinds, current)).toBe("continue");
  // A committed batch resets the count of failed attempts.
  expect((await load(id)).attempts).toBe(0);
  while ((await runBatch(database(), kinds, current)) === "continue");
  expect(await marks()).toEqual([[1, 1000]]);
  expect(await load(id)).toMatchObject({ status: "succeeded", processedCount: 1000 });
});

it("rolls back a failed batch alone, and retries it", async () => {
  const id = await queue();
  let failures = 0;
  hooks.afterMark = async (after) => {
    if (after === 300 && failures < 2) {
      failures += 1;
      throw new AppError("forbidden");
    }
  };

  await run();
  expect(await load(id)).toMatchObject({
    status: "queued",
    attempts: 1,
    lastErrorCode: "forbidden",
    cursor: { after: 300 },
    leaseToken: null,
  });
  expect((await load(id)).availableAt.getTime()).toBeGreaterThan(Date.now() + 5_000);
  expect(await run()).toBe(0);

  await change(id, { availableAt: past });
  await run();
  expect((await load(id)).attempts).toBe(2);
  await change(id, { availableAt: past });
  await run();

  expect(await marks()).toEqual([[1, 1000]]);
  expect(await load(id)).toMatchObject({ status: "succeeded", attempts: 0, lastErrorCode: null });
});

it("fails a job after too many attempts, keeping its earlier batches", async () => {
  const id = await queue();
  hooks.afterMark = async (after) => {
    if (after === 500) throw new Error("always");
  };

  for (let attempt = 1; attempt <= MAX_BATCH_ATTEMPTS; attempt += 1) {
    await change(id, { availableAt: past });
    expect(await run()).toBe(1);
  }
  expect(await load(id)).toMatchObject({
    status: "failed",
    attempts: MAX_BATCH_ATTEMPTS,
    lastErrorCode: "step_error",
    processedCount: 500,
    leaseToken: null,
  });
  expect(await marks()).toEqual([
    [0, 500],
    [1, 500],
  ]);
  await change(id, { availableAt: past });
  expect(await run()).toBe(0);
});

it("fails a job whose batch keeps crashing the process", async () => {
  const id = await queue();
  // The first claim, then a takeover after each crash, until the last crash ends it.
  for (let attempt = 1; attempt <= MAX_BATCH_ATTEMPTS; attempt += 1) {
    expect(await claimNextJob(database())).toBeDefined();
    await change(id, { leaseExpiresAt: past });
  }
  expect(await claimNextJob(database())).toBeUndefined();
  expect(await load(id)).toMatchObject({ status: "failed", lastErrorCode: "lease_expired" });
});

it.each([
  ["an unknown kind", { kind: "test.gone" }, "unknown_kind"],
  ["invalid stored input", { input: { from: "1" } }, "invalid_input"],
  ["an invalid stored cursor", { cursor: { after: "x" } }, "invalid_cursor"],
])("fails %s at once", async (_name, values, code) => {
  const id = await queue();
  await change(id, values);
  await run();
  expect(await load(id)).toMatchObject({ status: "failed", lastErrorCode: code, attempts: 1 });
  expect(await marks()).toEqual([[0, 1000]]);
});

it("retries a step's own validation error rather than failing the job", async () => {
  const id = await queue();
  hooks.afterMark = async () => void z.string().parse(1);
  await run();
  expect(await load(id)).toMatchObject({ status: "queued", lastErrorCode: "step_error" });
});

it("never runs one job in two runners at once", async () => {
  await queue({ from: 1, to: 1000, batch: 50 });
  let active = 0;
  let most = 0;
  hooks.afterMark = async () => {
    active += 1;
    most = Math.max(most, active);
    await delay(5);
    active -= 1;
  };

  const claimed = await Promise.all([run({ maxBatches: 3 }), run({ maxBatches: 3 }), run({ maxBatches: 3 })]);
  while ((await run({ maxBatches: 3 })) > 0);
  expect(most).toBe(1);
  expect(claimed.reduce((sum, count) => sum + count, 0)).toBeGreaterThan(0);
  expect(await marks()).toEqual([[1, 1000]]);
});

it("lets a second job progress while a long one runs", async () => {
  const long = await queue({ from: 1, to: 1000, batch: 10 });
  const short = await queue({ from: 1, to: 1000, batch: 1000 });
  // Both mark the same rows, so each row ends with two marks.
  await run({ maxBatches: 3, limit: 2 });

  expect(await load(short)).toMatchObject({ status: "succeeded" });
  expect(await load(long)).toMatchObject({ status: "queued", processedCount: 30, cursor: { after: 30 } });
  expect(hooks.steps.map((step) => step.jobId)).toEqual([long, long, long, short]);

  while ((await run({ maxBatches: 50 })) > 0);
  expect(await load(long)).toMatchObject({ status: "succeeded", processedCount: 1000 });
  expect(await marks()).toEqual([[2, 1000]]);
});

it("cancels a waiting job at once, and a running one between batches", async () => {
  const waiting = await queue();
  expect(await withTransaction(database(), (tx) => cancelJob(tx, waiting))).toBe(true);
  expect(await load(waiting)).toMatchObject({ status: "cancelled" });
  expect(await run()).toBe(0);

  const running = await queue();
  const claimed = (await claimNextJob(database()))!;
  expect(await runBatch(database(), kinds, claimed)).toBe("continue");
  expect(await withTransaction(database(), (tx) => cancelJob(tx, running))).toBe(true);
  expect(await runBatch(database(), kinds, claimed)).toBe("cancelled");
  expect(await load(running)).toMatchObject({ status: "cancelled", processedCount: 100, leaseToken: null });
  expect(await marks()).toEqual([
    [0, 900],
    [1, 100],
  ]);
  expect(await withTransaction(database(), (tx) => cancelJob(tx, running))).toBe(false);
});

it("refuses to run jobs inside a transaction", async () => {
  await expect(withTransaction(database(), () => runJobs(database(), kinds))).rejects.toThrow(
    "Not allowed inside a transaction",
  );
});

it("deletes only old succeeded and cancelled jobs", async () => {
  const [old, recent, cancelled, failed] = [await queue(), await queue(), await queue(), await queue()];
  const long = sql`clock_timestamp() - interval '31 days'`;
  await change(old, { status: "succeeded", finishedAt: long });
  await change(recent, { status: "succeeded", finishedAt: past });
  await change(cancelled, { status: "cancelled", finishedAt: long });
  await change(failed, { status: "failed", finishedAt: long });

  await deleteOldFinishedJobs(database());
  const left = await Promise.all([old, recent, cancelled, failed].map(load));
  expect(left.map((row) => row?.id)).toEqual([undefined, recent, undefined, failed]);
});
