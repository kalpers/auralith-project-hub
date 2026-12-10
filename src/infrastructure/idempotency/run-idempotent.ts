import { and, eq, isNull, lte, sql } from "drizzle-orm";
import { z } from "zod";

import type { Database } from "@/db";
import { idempotencyKeys } from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import type { Transaction } from "@/infrastructure/transactions/with-transaction";

import { hashRequest, type JsonValue } from "./request-hash";
import { RETENTION } from "@/infrastructure/retention";

const keySchema = z.string().min(1).max(200);
const resultSchema = z.record(z.string(), z.uuid());
const now = sql`clock_timestamp()`;
const expiry = sql`clock_timestamp() + make_interval(hours => ${RETENTION.idempotencyHours})`;

/**
 * Runs a command once per key, in the caller's transaction. A repeat with the same input returns
 * the stored result, and one with different input is a conflict. Permission is checked every time.
 * Results hold IDs only.
 */
export async function runIdempotent<R extends Record<string, string>>(
  tx: Transaction,
  command: {
    organizationId: string;
    actorUserId: string | null;
    operation: string;
    key: string;
    input: JsonValue;
    authorize: () => Promise<void>;
    execute: () => Promise<R>;
  },
): Promise<R> {
  const { organizationId, actorUserId, operation } = command;
  const key = keySchema.parse(command.key);
  const requestHash = hashRequest(command.input);

  // A simultaneous repeat waits here until the first transaction ends.
  const [claimed] = await tx
    .insert(idempotencyKeys)
    .values({ organizationId, actorUserId, operation, key, requestHash, expiresAt: expiry })
    .onConflictDoUpdate({
      target: [
        idempotencyKeys.organizationId,
        idempotencyKeys.actorUserId,
        idempotencyKeys.operation,
        idempotencyKeys.key,
      ],
      set: { requestHash, result: null, createdAt: now, expiresAt: expiry },
      setWhere: lte(idempotencyKeys.expiresAt, now),
    })
    .returning({ id: idempotencyKeys.id });

  // After any wait, so a permission removed meanwhile counts. A refusal rolls back the claim.
  await command.authorize();

  if (claimed) {
    const result = await command.execute();
    await tx
      .update(idempotencyKeys)
      .set({ result: resultSchema.parse(result) })
      .where(eq(idempotencyKeys.id, claimed.id));
    return result;
  }

  // The conflicting insert locked the row, so cleanup can't remove it before this read.
  const [stored] = await tx
    .select({ requestHash: idempotencyKeys.requestHash, result: idempotencyKeys.result })
    .from(idempotencyKeys)
    .where(
      and(
        eq(idempotencyKeys.organizationId, organizationId),
        actorUserId === null
          ? isNull(idempotencyKeys.actorUserId)
          : eq(idempotencyKeys.actorUserId, actorUserId),
        eq(idempotencyKeys.operation, operation),
        eq(idempotencyKeys.key, key),
      ),
    );

  if (!stored?.result || stored.requestHash !== requestHash) throw new AppError("conflict");
  return stored.result as R;
}

export async function deleteExpiredIdempotencyKeys(database: Database): Promise<void> {
  await database.delete(idempotencyKeys).where(lte(idempotencyKeys.expiresAt, now));
}
