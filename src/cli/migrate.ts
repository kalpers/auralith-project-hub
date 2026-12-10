import { getEnv } from "../config/env";
import { loadLocalEnv, requireMigrationDatabaseUrl } from "../config/tooling-env";
import { migrateDatabase } from "../db/migrate";

// Applies migrations and sets up the runtime role, as the owner (Phase 22 D2). The production
// image runs this in its one-shot `migrate` service; development keeps `npm run db:migrate`.
async function main() {
  loadLocalEnv();
  const { runtimeRole, created } = await migrateDatabase(requireMigrationDatabaseUrl(), getEnv().DATABASE_URL);
  process.stdout.write(`Migrations applied. ${created ? "Created" : "Updated"} the runtime role ${runtimeRole}.\n`);
}

main().catch((error: unknown) => {
  // Our own messages never hold a password. PostgreSQL's errors don't repeat statements.
  process.stderr.write(`Migrating the database failed: ${error instanceof Error ? error.message : "unknown error"}\n`);
  process.exitCode = 1;
});
