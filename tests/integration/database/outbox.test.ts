import { randomUUID } from "node:crypto";

import { eq, sql } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { z } from "zod";

import { getDatabase } from "@/db";
import { outboxEvents } from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import {
  claimNextEvent,
  deleteOldDeliveredEvents,
  dispatchOutbox,
  recordResult,
  type OutboxDelivery,
} from "@/infrastructure/outbox/dispatch-outbox";
import { MAX_DELIVERY_ATTEMPTS } from "@/infrastructure/outbox/retry-policy";
import { writeOutboxEvent } from "@/infrastructure/outbox/write-outbox-event";
import { withTransaction } from "@/infrastructure/transactions/with-transaction";

import { getTestOrganizationId } from "../../helpers/organization";

const definitions = { "test.sent": z.strictObject({ itemId: z.uuid() }) };
let organizationId: string;

beforeAll(async () => {
  organizationId = await getTestOrganizationId();
});
beforeEach(async () => {
  await getDatabase().delete(outboxEvents);
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

const send = () =>
  withTransaction(getDatabase(), (tx) =>
    writeOutboxEvent(tx, definitions, {
      organizationId,
      event: "test.sent",
      payload: { itemId: randomUUID() },
    }),
  );
const load = async (id: string) =>
  (await getDatabase().select().from(outboxEvents).where(eq(outboxEvents.id, id)))[0];
const change = (id: string, values: object) =>
  getDatabase().update(outboxEvents).set(values).where(eq(outboxEvents.id, id));
const past = sql`clock_timestamp() - interval '1 second'`;
const dispatch = (handler: (delivery: OutboxDelivery) => Promise<void>) =>
  dispatchOutbox(getDatabase(), definitions, { "test.sent": handler });

it("delivers a committed event once", async () => {
  const id = await send();
  const handler = vi.fn(async () => {});
  expect(await dispatch(handler)).toBe(1);
  expect(await dispatch(handler)).toBe(0);
  expect(handler).toHaveBeenCalledOnce();
  expect(handler).toHaveBeenCalledWith(expect.objectContaining({ eventId: id, organizationId }));
  expect(await load(id)).toMatchObject({ status: "delivered", attempts: 1, leaseToken: null });
});

it("doesn't see an event before its transaction commits", async () => {
  let commit = () => {};
  const held = new Promise<void>((resolve) => (commit = resolve));
  let written = () => {};
  const isWritten = new Promise<void>((resolve) => (written = resolve));
  const open = withTransaction(getDatabase(), async (tx) => {
    await writeOutboxEvent(tx, definitions, {
      organizationId,
      event: "test.sent",
      payload: { itemId: randomUUID() },
    });
    written();
    await held;
  });

  await isWritten;
  expect(await claimNextEvent(getDatabase())).toBeUndefined();
  commit();
  await open;
  expect(await claimNextEvent(getDatabase())).toBeDefined();
});

it("delivers outside any transaction", async () => {
  await send();
  let allowed = false;
  await dispatch(async () => {
    await withTransaction(getDatabase(), async () => {});
    allowed = true;
  });
  expect(allowed).toBe(true);
});

it("never gives two dispatchers the same event", async () => {
  await Promise.all(Array.from({ length: 5 }, send));
  const seen: string[] = [];
  const handler = async ({ eventId }: OutboxDelivery) => void seen.push(eventId);
  await Promise.all([dispatch(handler), dispatch(handler), dispatch(handler)]);
  // A dispatcher may stop early while others hold rows, so finish any that remain.
  await dispatch(handler);
  expect(seen).toHaveLength(5);
  expect(new Set(seen).size).toBe(5);
});

it("takes over an expired lease, and refuses the old holder's result", async () => {
  const id = await send();
  const old = await claimNextEvent(getDatabase());
  expect(await claimNextEvent(getDatabase())).toBeUndefined();

  await change(id, { leaseExpiresAt: past });
  const current = await claimNextEvent(getDatabase());
  expect(current).toMatchObject({ id, attempts: 2 });
  expect(await recordResult(getDatabase(), old!, { delivered: true })).toBe(false);
  expect((await load(id)).status).toBe("processing");
  expect(await recordResult(getDatabase(), current!, { delivered: true })).toBe(true);
});

it("takes over an expired lease before newer waiting events, so a backlog never strands it (Phase 21)", async () => {
  const crashed = await send();
  await claimNextEvent(getDatabase());
  await change(crashed, { leaseExpiresAt: past });
  const waiting = await Promise.all(Array.from({ length: 3 }, send));
  expect(await claimNextEvent(getDatabase())).toMatchObject({ id: crashed, attempts: 2 });
  const next = await claimNextEvent(getDatabase());
  expect(waiting).toContain(next!.id);
});

it("retries a failure later, then keeps it as failed", async () => {
  const id = await send();
  const fail = async () => {
    throw new AppError("forbidden");
  };

  for (let attempt = 1; attempt <= MAX_DELIVERY_ATTEMPTS; attempt += 1) {
    expect(await dispatch(fail)).toBe(1);
    const row = await load(id);
    expect(row).toMatchObject({
      status: attempt === MAX_DELIVERY_ATTEMPTS ? "failed" : "pending",
      attempts: attempt,
      lastErrorCode: "forbidden",
    });
    if (row.status === "pending") {
      expect(row.availableAt.getTime()).toBeGreaterThan(Date.now() + 20_000);
      expect(await dispatch(fail)).toBe(0);
      await change(id, { availableAt: past });
    }
  }
  expect(await dispatch(fail)).toBe(0);
});

it("fails an event whose last delivery crashed", async () => {
  const id = await send();
  await claimNextEvent(getDatabase());
  await change(id, { attempts: MAX_DELIVERY_ATTEMPTS, leaseExpiresAt: past });
  expect(await claimNextEvent(getDatabase())).toBeUndefined();
  expect(await load(id)).toMatchObject({ status: "failed", lastErrorCode: "lease_expired" });
});

it("fails an invalid payload at once, and retries a missing handler or handler validation error", async () => {
  const invalid = await send();
  await change(invalid, { payload: { itemId: "not an id" } });
  const handler = vi.fn();
  await dispatch(handler);
  expect(handler).not.toHaveBeenCalled();
  expect(await load(invalid)).toMatchObject({ status: "failed", lastErrorCode: "invalid_payload" });

  const unhandled = await send();
  await dispatchOutbox(getDatabase(), definitions, {});
  expect(await load(unhandled)).toMatchObject({ status: "pending", lastErrorCode: "handler_error" });

  const thrown = await send();
  await dispatch(async () => void z.string().parse(1));
  expect(await load(thrown)).toMatchObject({ status: "pending", lastErrorCode: "handler_error" });
});

it("deletes only old delivered events", async () => {
  const [old, recent, failed] = [await send(), await send(), await send()];
  const long = sql`clock_timestamp() - interval '31 days'`;
  await change(old, { status: "delivered", deliveredAt: long });
  await change(recent, { status: "delivered", deliveredAt: past });
  await change(failed, { status: "failed", createdAt: long });

  await deleteOldDeliveredEvents(getDatabase());
  expect([await load(old), await load(recent), await load(failed)].map((row) => row?.id)).toEqual([
    undefined,
    recent,
    failed,
  ]);
});
