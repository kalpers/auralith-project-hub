import { loadLocalEnv, switchToTestDatabase } from "../../src/config/tooling-env";
import { closeDatabase } from "../../src/db";
import { IMPORT_JOB } from "../../src/workflows/import-csv";
import { settleBackgroundWork } from "./notifications";

/**
 * Runs waiting import checks and imports for the browser tests (Phase 19), and waits for any the
 * web process's worker took first. Test database only.
 */
async function main() {
  loadLocalEnv();
  switchToTestDatabase();
  await settleBackgroundWork([IMPORT_JOB]);
  await closeDatabase();
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Unknown error");
  process.exit(1);
});
