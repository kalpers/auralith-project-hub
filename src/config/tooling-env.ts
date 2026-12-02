import { loadEnvConfig } from "@next/env";

import { getEnv, parseEnv } from "./env";
import { assertSafeTestDatabaseUrl } from "./test-database-url";

/** Loads .env for processes Next.js does not start. */
export function loadLocalEnv(): void {
  loadEnvConfig(process.cwd(), process.env.NODE_ENV !== "production");
}

export function isCi(): boolean {
  return Boolean(process.env.CI);
}

/** The validated test database URL. Throws unless it is safe to use for tests. */
export function requireTestDatabaseUrl(): string {
  // Not cached, so switchToTestDatabase can still change DATABASE_URL.
  const url = parseEnv(process.env).TEST_DATABASE_URL;

  if (!url) {
    throw new Error("TEST_DATABASE_URL is not set");
  }

  assertSafeTestDatabaseUrl(url);
  return url;
}

/** Points this process at the test database. Must run before the first getEnv(). */
export function switchToTestDatabase(): void {
  const url = requireTestDatabaseUrl();
  process.env.DATABASE_URL = url;

  if (getEnv().DATABASE_URL !== url) {
    throw new Error("Configuration was read before switching to the test database");
  }
}

/** The environment for a child web process that uses the test database. */
export function testWebProcessEnv(mode: "dev" | "start"): NodeJS.ProcessEnv {
  return {
    ...process.env,
    NODE_ENV: mode === "start" ? "production" : "development",
    DATABASE_URL: requireTestDatabaseUrl(),
  };
}
