import { getEnv } from "../config/env";
import { loadLocalEnv, requireMigrationDatabaseUrl } from "../config/tooling-env";
import { applyRoles } from "../db/roles";

// Sets up the runtime role from DATABASE_URL, as the owner in MIGRATION_DATABASE_URL (Phase 1
// D6). Run after every migration; `npm run db:migrate` does. Safe to run again.
async function main() {
  loadLocalEnv();
  const { runtimeRole, created } = await applyRoles(requireMigrationDatabaseUrl(), getEnv().DATABASE_URL);
  process.stdout.write(`${created ? "Created" : "Updated"} the runtime role ${runtimeRole}.\n`);
}

main().catch((error: unknown) => {
  // Our own messages never hold a password. PostgreSQL's errors don't repeat statements.
  process.stderr.write(
    `Setting up database roles failed: ${error instanceof Error ? error.message : "unknown error"}\n`,
  );
  process.exitCode = 1;
});
