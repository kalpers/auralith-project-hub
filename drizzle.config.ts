import { defineConfig } from "drizzle-kit";

import { loadLocalEnv, requireMigrationDatabaseUrl } from "./src/config/tooling-env";

loadLocalEnv();

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema/index.ts",
  out: "./drizzle/migrations",
  // Migrations run as the owner of the schema (Phase 1 D5).
  dbCredentials: { url: requireMigrationDatabaseUrl() },
});
