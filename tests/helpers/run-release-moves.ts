import { loadLocalEnv, switchToTestDatabase } from "../../src/config/tooling-env";
import { closeDatabase } from "../../src/db";
import { VERSION_MOVE_JOB } from "../../src/modules/releases/releases";
import { settleBackgroundWork } from "./notifications";

/**
 * Runs waiting release moves for the browser tests (Phase 15), and waits for any the web process's
 * worker took first. Test database only.
 */
async function main() {
  loadLocalEnv();
  switchToTestDatabase();
  await settleBackgroundWork([VERSION_MOVE_JOB]);
  await closeDatabase();
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Unknown error");
  process.exit(1);
});
