import { afterAll } from "vitest";

import { loadLocalEnv, switchToTestDatabase } from "../../src/config/tooling-env";
import { closeDatabase } from "../../src/db";
import { closeOwnerDb } from "./owner-database";

loadLocalEnv();
switchToTestDatabase();

afterAll(async () => {
  await closeDatabase();
  await closeOwnerDb();
});
