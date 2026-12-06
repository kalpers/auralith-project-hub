import { loadLocalEnv, switchToTestDatabase } from "../../src/config/tooling-env";
import { closeDatabase } from "../../src/db";
import { BULK_EDIT_JOB } from "../../src/workflows/bulk-edit";
import { settleBackgroundWork } from "./notifications";

/**
 * Runs waiting bulk edits and makes their notices for the browser tests (Phase 14), and waits for
 * any the web process's worker took first. Test database only.
 */
async function main() {
  loadLocalEnv();
  switchToTestDatabase();
  await settleBackgroundWork([BULK_EDIT_JOB]);
  await closeDatabase();
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Unknown error");
  process.exit(1);
});
