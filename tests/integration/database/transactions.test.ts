import { randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";
import { beforeAll, expect, it } from "vitest";
import { z } from "zod";

import { getDatabase } from "@/db";
import { auditEvents, backgroundJobs, idempotencyKeys, organizations, outboxEvents } from "@/db/schema";
import { defineJobKind } from "@/infrastructure/jobs/job-definitions";
import { queueJob } from "@/infrastructure/jobs/queue-job";
import { runIdempotent } from "@/infrastructure/idempotency/run-idempotent";
import { dispatchOutbox } from "@/infrastructure/outbox/dispatch-outbox";
import { writeOutboxEvent } from "@/infrastructure/outbox/write-outbox-event";
import { updateVersioned } from "@/infrastructure/transactions/update-versioned";
import { withTransaction } from "@/infrastructure/transactions/with-transaction";
import { writeAuditEvent } from "@/modules/auditing/write-audit-event";

import { getTestOrganizationId } from "../../helpers/organization";

const definitions = { "test.sent": z.strictObject({ itemId: z.uuid() }) };
const jobKinds = {
  "test.noop": defineJobKind({
    input: z.strictObject({ itemId: z.uuid() }),
    cursor: z.strictObject({}),
    result: z.strictObject({}),
    step: async () => ({ done: true, processed: 0, result: {} }),
  }),
};
let organizationId: string;
beforeAll(async () => {
  organizationId = await getTestOrganizationId();
});

const loadOrganization = async () => (await getDatabase().select().from(organizations))[0];

async function writeEverything(outcome: "commit" | "fail") {
  const id = randomUUID();
  const before = await loadOrganization();
  const run = withTransaction(getDatabase(), (tx) =>
    runIdempotent(tx, {
      organizationId,
      actorUserId: null,
      operation: "test.write",
      key: id,
      input: {},
      authorize: async () => {},
      execute: async () => {
        await updateVersioned(
          tx,
          organizations,
          { id: organizationId, expectedVersion: before.version },
          { name: id },
        );
        await writeAuditEvent(tx, {
          organizationId,
          event: "organization.created",
          actor: { type: "system" },
          target: { type: "test", id },
          details: {},
          requestId: id,
        });
        await writeOutboxEvent(tx, definitions, {
          organizationId,
          event: "test.sent",
          payload: { itemId: id },
        });
        await queueJob(tx, jobKinds, {
          organizationId,
          kind: "test.noop",
          input: { itemId: id },
          requestedByUserId: null,
        });
        if (outcome === "fail") throw new Error("stop");
        return { id };
      },
    }),
  );
  if (outcome === "fail") await expect(run).rejects.toThrow("stop");
  else await run;

  const database = getDatabase();
  const outbox = await database.select().from(outboxEvents);
  return {
    renamed: (await loadOrganization()).name === id,
    audit: (await database.select().from(auditEvents).where(eq(auditEvents.targetId, id))).length,
    outbox: outbox.filter((row) => row.payload.itemId === id).length,
    jobs: (await database.select().from(backgroundJobs)).filter((row) => row.input.itemId === id).length,
    keys: (await database.select().from(idempotencyKeys).where(eq(idempotencyKeys.key, id))).length,
  };
}

it("commits the change, audit, outbox, job and key together", async () => {
  expect(await writeEverything("commit")).toEqual({ renamed: true, audit: 1, outbox: 1, jobs: 1, keys: 1 });
});

it("rolls back the change, audit, outbox, job and key together", async () => {
  expect(await writeEverything("fail")).toEqual({ renamed: false, audit: 0, outbox: 0, jobs: 0, keys: 0 });
});

it("retries a deadlock", async () => {
  const add = async () =>
    (
      await getDatabase()
        .insert(outboxEvents)
        .values({ organizationId, event: "test.sent", payload: {} })
        .returning({ id: outboxEvents.id })
    )[0].id;
  const [first, second] = [await add(), await add()];
  let attempts = 0;
  let arrived = 0;
  let release = () => {};
  const bothHoldOne = new Promise<void>((resolve) => (release = resolve));

  const lockInOrder = (ids: string[]) =>
    withTransaction(getDatabase(), async (tx) => {
      attempts += 1;
      await tx.update(outboxEvents).set({ event: "test.locked" }).where(eq(outboxEvents.id, ids[0]));
      arrived += 1;
      if (arrived === 2) release();
      await bothHoldOne;
      await tx.update(outboxEvents).set({ event: "test.locked" }).where(eq(outboxEvents.id, ids[1]));
    });

  await Promise.all([lockInOrder([first, second]), lockInOrder([second, first])]);
  expect(attempts).toBe(3);
});

it("stops after three attempts", async () => {
  let attempts = 0;
  await expect(
    withTransaction(getDatabase(), async () => {
      attempts += 1;
      throw Object.assign(new Error("serialization"), { code: "40001" });
    }),
  ).rejects.toThrow("serialization");
  expect(attempts).toBe(3);
});

it("does not retry other errors", async () => {
  let attempts = 0;
  await expect(
    withTransaction(getDatabase(), async () => {
      attempts += 1;
      throw new Error("no retry");
    }),
  ).rejects.toThrow("no retry");
  expect(attempts).toBe(1);
});

it("refuses nested transactions and delivery inside a transaction", async () => {
  await expect(
    withTransaction(getDatabase(), () => withTransaction(getDatabase(), async () => {})),
  ).rejects.toThrow("Not allowed inside a transaction");
  await expect(
    withTransaction(getDatabase(), () => dispatchOutbox(getDatabase(), definitions, {})),
  ).rejects.toThrow("Not allowed inside a transaction");
});

it("gives one of two simultaneous updates a conflict", async () => {
  const { version } = await loadOrganization();
  const rename = (name: string) =>
    withTransaction(getDatabase(), (tx) =>
      updateVersioned(tx, organizations, { id: organizationId, expectedVersion: version }, { name }),
    );

  const results = await Promise.allSettled([rename("One"), rename("Two")]);
  const rejected = results.filter((result) => result.status === "rejected");
  expect(rejected).toHaveLength(1);
  expect(rejected[0].reason).toMatchObject({ name: "AppError", code: "conflict" });
  expect((await loadOrganization()).version).toBe(version + 1);
});

it("doesn't accept a plain database as a transaction", () => {
  // Checked by typecheck, never run. An unused expectation fails it.
  const compileOnly = () =>
    // @ts-expect-error a Database is not a Transaction
    updateVersioned(getDatabase(), organizations, { id: "", expectedVersion: 1 }, { name: "x" });
  expect(compileOnly).toBeTypeOf("function");
});
