import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";

import { applyRoles, type RoleSummary } from "./roles";

/** Where generated migrations are, from the project or image folder. */
export const MIGRATIONS_FOLDER = "drizzle/migrations";

/** Any fixed number, so two migration runs on one database wait for each other. */
const MIGRATION_LOCK = 4_220_221;

/**
 * Applies pending migrations as the owner, with `drizzle-orm`'s migrator: the same journal and
 * history table as `drizzle-kit migrate`, without shipping drizzle-kit (Phase 22 D2). Then sets up
 * the runtime role, as `npm run db:migrate` does. Safe to run again.
 */
export async function migrateDatabase(
  ownerUrl: string,
  runtimeUrl: string,
  migrationsFolder = MIGRATIONS_FOLDER,
): Promise<RoleSummary> {
  const client = postgres(ownerUrl, { max: 1, connect_timeout: 10, onnotice: () => {} });
  try {
    // A session lock on this one connection, held while the migrator and the role setup run.
    await client`select pg_advisory_lock(${MIGRATION_LOCK})`;
    try {
      await migrate(drizzle(client), { migrationsFolder });
      return await applyRoles(ownerUrl, runtimeUrl);
    } finally {
      await client`select pg_advisory_unlock(${MIGRATION_LOCK})`;
    }
  } finally {
    await client.end();
  }
}
