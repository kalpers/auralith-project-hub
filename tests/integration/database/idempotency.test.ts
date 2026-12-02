import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

import { eq, sql } from "drizzle-orm";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";

import { getDatabase } from "@/db";
import { idempotencyKeys } from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import {
  deleteExpiredIdempotencyKeys,
  runIdempotent,
} from "@/infrastructure/idempotency/run-idempotent";
import type { JsonValue } from "@/infrastructure/idempotency/request-hash";
import { withTransaction } from "@/infrastructure/transactions/with-transaction";

import { createUser } from "../../helpers/accounts";
import { getTestOrganizationId } from "../../helpers/organization";

let organizationId: string;
let key: string;
const execute = vi.fn(async (): Promise<Record<string, string>> => ({ id: randomUUID() }));

beforeAll(async () => {
  organizationId = await getTestOrganizationId();
});
beforeEach(() => {
  key = randomUUID();
  execute.mockClear();
});

const run = (
  options: {
    actorUserId?: string | null;
    operation?: string;
    input?: JsonValue;
    authorize?: () => Promise<void>;
    execute?: () => Promise<Record<string, string>>;
  } = {},
) =>
  withTransaction(getDatabase(), (tx) =>
    runIdempotent(tx, {
      organizationId,
      actorUserId: null,
      operation: "test.run",
      key,
      input: { a: 1 },
      authorize: async () => {},
      execute,
      ...options,
    }),
  );

const expire = () =>
  getDatabase()
    .update(idempotencyKeys)
    .set({ expiresAt: sql`clock_timestamp() - interval '1 second'` })
    .where(eq(idempotencyKeys.key, key));

it.each(["system", "user"])("runs simultaneous repeats once (%s)", async (type) => {
  const actorUserId = type === "user" ? (await createUser()).id : null;
  const slow = vi.fn(async () => {
    await delay(100);
    return { id: randomUUID() };
  });
  const results = await Promise.all([1, 2, 3].map(() => run({ actorUserId, execute: slow })));
  expect(slow).toHaveBeenCalledOnce();
  expect(new Set(results.map((result) => result.id)).size).toBe(1);
});

it("refuses the same key with different input", async () => {
  await run();
  await expect(run({ input: { a: 2 } })).rejects.toMatchObject({ code: "conflict" });
  expect(execute).toHaveBeenCalledOnce();
});

it("doesn't share keys between actors or operations", async () => {
  const results = [
    await run(),
    await run({ actorUserId: (await createUser()).id }),
    await run({ actorUserId: (await createUser()).id }),
    await run({ operation: "test.other" }),
  ];
  expect(new Set(results.map((result) => result.id)).size).toBe(4);
});

it("checks permission again before returning a stored result", async () => {
  await run();
  const authorize = async () => {
    throw new AppError("not_found");
  };
  await expect(run({ authorize })).rejects.toMatchObject({ code: "not_found" });
});

it("lets a failed or refused command be retried", async () => {
  const fail = async () => {
    throw new AppError("forbidden");
  };
  await expect(run({ authorize: fail })).rejects.toThrow();
  await expect(run({ execute: fail })).rejects.toThrow();
  expect(await run()).toHaveProperty("id");
});

it("refuses results that are not IDs", async () => {
  await expect(run({ execute: async () => ({ title: "Secret plan" }) })).rejects.toThrow();
});

it("reuses an expired key, and cleanup deletes only expired keys", async () => {
  const first = await run();
  await expire();
  const second = await run({ input: { a: 2 } });
  expect(second.id).not.toBe(first.id);

  const stored = () => getDatabase().select().from(idempotencyKeys).where(eq(idempotencyKeys.key, key));
  await deleteExpiredIdempotencyKeys(getDatabase());
  expect(await stored()).toHaveLength(1);
  await expire();
  await deleteExpiredIdempotencyKeys(getDatabase());
  expect(await stored()).toHaveLength(0);
});
