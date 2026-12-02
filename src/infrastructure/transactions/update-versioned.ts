import { and, eq, sql, type SQL } from "drizzle-orm";
import type { PgColumn, PgTable, PgUpdateSetSource } from "drizzle-orm/pg-core";

import { AppError } from "@/infrastructure/errors/app-error";

import type { Transaction } from "./with-transaction";

type VersionedTable = PgTable & { id: PgColumn; version: PgColumn };

/**
 * Updates a row only if its version is unchanged, and increments the version.
 * Throws a conflict otherwise. The caller loads and authorizes the row first.
 */
export async function updateVersioned<T extends VersionedTable>(
  tx: Transaction,
  table: T,
  target: { id: string; expectedVersion: number; scope?: SQL },
  values: Omit<PgUpdateSetSource<T>, "id" | "version">,
): Promise<void> {
  const rows = await tx
    .update(table as PgTable)
    .set({ ...values, version: sql`${table.version} + 1` })
    .where(and(eq(table.id, target.id), eq(table.version, target.expectedVersion), target.scope))
    .returning({ id: table.id });

  if (rows.length === 0) throw new AppError("conflict");
}
