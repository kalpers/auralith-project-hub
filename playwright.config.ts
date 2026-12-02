import { defineConfig, devices } from "@playwright/test";

import { isCi, loadLocalEnv, requireTestDatabaseUrl } from "./src/config/tooling-env";

loadLocalEnv();
// Fails before anything starts if the test database is missing or unsafe.
requireTestDatabaseUrl();

const baseURL = "http://127.0.0.1:3200";

export default defineConfig({
  testDir: "./tests/e2e",
  forbidOnly: isCi(),
  retries: isCi() ? 2 : 0,
  // Test files share one database, and some change organization settings, so they run one at a time.
  workers: 1,
  reporter: "list",
  use: { baseURL, trace: "on-first-retry" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    // Locally `next dev`; CI tests the production build.
    command: `npx tsx tests/helpers/e2e-web-server.ts ${isCi() ? "start" : "dev"}`,
    url: `${baseURL}/api/health`,
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
