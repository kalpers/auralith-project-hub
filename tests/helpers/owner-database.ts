import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import { requireTestMigrationDatabaseUrl } from "@/config/tooling-env";
import type { Database } from "@/db";
import * as schema from "@/db/schema";

// Stored on globalThis so every test file in a worker shares one pool, closed after each file.
const store = globalThis as typeof globalThis & {
  auralithProjectsOwner?: { client: postgres.Sql; database: Database };
};

/**
 * The test database as its owner, for tests that change triggers or constraints to inject faults,
 * or check what the triggers refuse. The application itself never connects this way (Phase 1 D5).
 */
export function ownerDb(): Database {
  if (!store.auralithProjectsOwner) {
    const client = postgres(requireTestMigrationDatabaseUrl(), { max: 2, onnotice: () => {} });
    store.auralithProjectsOwner = { client, database: drizzle(client, { schema }) };
  }
  return store.auralithProjectsOwner.database;
}

export async function closeOwnerDb(): Promise<void> {
  const owner = store.auralithProjectsOwner;
  store.auralithProjectsOwner = undefined;
  await owner?.client.end();
}
