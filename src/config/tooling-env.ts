import path from "node:path";

import { loadEnvConfig } from "@next/env";

import { getEnv, parseEnv } from "./env";
import { assertSafeTestDatabaseUrl } from "./test-database-url";

/** Loads .env for processes Next.js does not start. */
export function loadLocalEnv(): void {
  loadEnvConfig(process.cwd(), process.env.NODE_ENV !== "production");
}

/**
 * Hosts the dev server accepts besides localhost: the host of APP_BASE_URL, so the site can be
 * opened from another computer by its network address (npm run dev:network).
 */
export function devAllowedOrigins(): string[] {
  const hosts = new Set(["127.0.0.1"]);
  const base = process.env.APP_BASE_URL;
  if (base && URL.canParse(base)) hosts.add(new URL(base).hostname);
  return [...hosts];
}

/** An address set in DEV_NETWORK_HOST, to pick one when the computer has several. */
export function devNetworkHost(): string | undefined {
  return process.env.DEV_NETWORK_HOST || undefined;
}

/** The environment for a dev server opened at baseUrl. */
export function devNetworkProcessEnv(baseUrl: string): NodeJS.ProcessEnv {
  return { ...process.env, APP_BASE_URL: baseUrl };
}

export function isCi(): boolean {
  return Boolean(process.env.CI);
}

/** Where browser tests save screenshots for a completion report, if set (Phase 3 D16). */
export function screenshotFolder(): string | undefined {
  return process.env.SCREENSHOT_DIR || undefined;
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

/**
 * The owner's URL for the test database, used to recreate it, migrate it and inject faults in
 * tests. The same database as TEST_DATABASE_URL, under a different role.
 */
export function requireTestMigrationDatabaseUrl(): string {
  const url = parseEnv(process.env).TEST_MIGRATION_DATABASE_URL;
  if (!url) throw new Error("TEST_MIGRATION_DATABASE_URL is not set");
  assertSafeTestDatabaseUrl(url);
  const owner = new URL(url);
  const runtime = new URL(requireTestDatabaseUrl());
  if (owner.host !== runtime.host || owner.pathname !== runtime.pathname) {
    throw new Error("TEST_MIGRATION_DATABASE_URL must name the same database as TEST_DATABASE_URL");
  }
  return url;
}

/** The role that owns the schema, for migrations and db:roles (Phase 1 D5, D6). */
export function requireMigrationDatabaseUrl(): string {
  const url = getEnv().MIGRATION_DATABASE_URL;
  if (!url) throw new Error("MIGRATION_DATABASE_URL is not set");
  return url;
}

/** The PostgreSQL client tool to run: from POSTGRES_BIN_DIR, or from PATH (Phase 20 C5, D24). */
export function postgresTool(name: "pg_dump" | "pg_restore"): string {
  const folder = getEnv().POSTGRES_BIN_DIR;
  const file = process.platform === "win32" ? `${name}.exe` : name;
  return folder ? path.join(folder, file) : file;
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
    // Browser tests hand links over, and must never send real email.
    SMTP_HOST: "",
    SMTP_USER: "",
    SMTP_PASSWORD: "",
    // Uploads from browser tests go to a folder of their own, never the developer's files (Phase 11).
    FILE_STORAGE: "disk",
    FILE_DIRECTORY: ".local/test-files",
    CLAMAV_HOST: "",
    // Browser tests sign in and click far faster than a person (Phase 20 D16). Loopback only.
    RATE_LIMITS: "off",
  };
}

/** The environment for a PostgreSQL tool: this process's, plus what the tool needs (Phase 20 D27). */
export function toolEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return { ...process.env, ...extra };
}
