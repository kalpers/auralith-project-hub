import { loadLocalEnv, switchToTestDatabase } from "../../src/config/tooling-env";
import { closeDatabase } from "../../src/db";
import { deliverNotices } from "./notifications";

/**
 * Makes the notices waiting in the outbox, as the worker would, for the browser tests (Phase 13).
 * The test web server runs no worker. Test database only.
 */
async function main() {
  loadLocalEnv();
  switchToTestDatabase();
  await deliverNotices();
  await closeDatabase();
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Unknown error");
  process.exit(1);
});
