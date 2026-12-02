import { afterAll } from "vitest";

import { loadLocalEnv, switchToTestDatabase } from "../../src/config/tooling-env";
import { closeDatabase } from "../../src/db";

loadLocalEnv();
switchToTestDatabase();

afterAll(closeDatabase);
