import { loadLocalEnv, switchToTestDatabase } from "../../src/config/tooling-env";
import { closeDatabase } from "../../src/db";
import { settleBackgroundWork } from "./notifications";

/**
 * Makes the notices waiting in the outbox for the browser tests (Phase 13), and waits for any the
 * web process's worker took first. Test database only.
 */
async function main() {
  loadLocalEnv();
  switchToTestDatabase();
  await settleBackgroundWork([]);
  await closeDatabase();
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Unknown error");
  process.exit(1);
});
