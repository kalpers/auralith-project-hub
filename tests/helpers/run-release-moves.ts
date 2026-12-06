import { loadLocalEnv, switchToTestDatabase } from "../../src/config/tooling-env";
import { closeDatabase, getDatabase } from "../../src/db";
import { jobKinds } from "../../src/infrastructure/jobs/job-kinds";
import { runJobs } from "../../src/infrastructure/jobs/run-jobs";
import { VERSION_MOVE_JOB } from "../../src/modules/releases/releases";

/**
 * Runs waiting release moves for the browser tests (Phase 15), so a test needn't wait for the web
 * process's worker to poll. Test database only.
 */
async function main() {
  loadLocalEnv();
  switchToTestDatabase();
  await runJobs(getDatabase(), jobKinds, { kinds: [VERSION_MOVE_JOB], limit: 20, maxMilliseconds: 60_000, maxBatches: 100 });
  await closeDatabase();
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Unknown error");
  process.exit(1);
});
