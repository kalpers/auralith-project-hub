import { defineConfig, devices } from "@playwright/test";

import { isCi } from "../../src/config/tooling-env";

/**
 * The production stack test (Phase 22 D18): `npm run test:release`. Starts deploy/compose.yml
 * itself from the image built as IMAGE in release.env, so build that first:
 *   docker build -t auralith-project-hub:release-test .
 * Needs ports 80 and 443 free on this machine.
 */
export default defineConfig({
  testDir: ".",
  forbidOnly: isCi(),
  workers: 1,
  reporter: "list",
  use: {
    baseURL: "https://projects.test",
    // Caddy's own certificate authority signs the test certificate.
    ignoreHTTPSErrors: true,
    trace: "retain-on-failure",
    launchOptions: { args: ["--host-resolver-rules=MAP projects.test 127.0.0.1"] },
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
