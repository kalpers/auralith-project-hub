import { loadLocalEnv, switchToTestDatabase } from "../../src/config/tooling-env";
import { closeDatabase, getDatabase } from "../../src/db";
import { jobKinds } from "../../src/infrastructure/jobs/job-kinds";
import { runJobs } from "../../src/infrastructure/jobs/run-jobs";
import { BULK_EDIT_JOB } from "../../src/workflows/bulk-edit";
import { deliverNotices } from "./notifications";

/**
 * Runs waiting bulk edits and makes their notices, as the worker would, for the browser tests
 * (Phase 14). The test web server runs no worker. Test database only.
 */
async function main() {
  loadLocalEnv();
  switchToTestDatabase();
  await runJobs(getDatabase(), jobKinds, { kinds: [BULK_EDIT_JOB], limit: 20, maxMilliseconds: 60_000, maxBatches: 100 });
  await deliverNotices();
  await closeDatabase();
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Unknown error");
  process.exit(1);
});
