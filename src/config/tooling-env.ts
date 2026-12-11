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

/**
 * The Docker build sets BUILD_STANDALONE=true for a self-contained server (Phase 22 D1). Other
 * builds keep the usual output, because `next start` refuses standalone builds.
 */
export function buildOutput(): "standalone" | undefined {
  return process.env.BUILD_STANDALONE === "true" ? "standalone" : undefined;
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

/**
 * Said when the owner's URL is missing. `npm start` migrates first (Phase 21), so it needs the URL
 * too, unless migrations run separately (Phase 22 D3).
 */
export const MISSING_MIGRATION_URL =
  "MIGRATION_DATABASE_URL is not set. Migrations, backups and admin commands run as the schema owner, " +
  "and npm start migrates before it starts. Set it to the owner's URL (see .env.example), or migrate " +
  "separately with npm run db:migrate and start the server with npx next start -H 127.0.0.1 -p 3200.";

/** The role that owns the schema, for migrations and db:roles (Phase 1 D5, D6). */
export function requireMigrationDatabaseUrl(): string {
  const url = getEnv().MIGRATION_DATABASE_URL;
  if (!url) throw new Error(MISSING_MIGRATION_URL);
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
    // GitHub is the fake one the browser test server starts, never the real one (Phase 23 D30).
    GITHUB_APP_ID: "4242",
    GITHUB_APP_PRIVATE_KEY_FILE: TEST_GITHUB_KEY_FILE,
    GITHUB_WEBHOOK_SECRET: TEST_GITHUB_WEBHOOK_SECRET,
    GITHUB_API_URL: `http://127.0.0.1:${TEST_GITHUB_PORT}`,
    GITHUB_WEB_URL: "https://github.com",
  };
}

/** The fake GitHub for browser tests: its port, the App key it accepts and the webhook secret (Phase 23 D30). */
export const TEST_GITHUB_PORT = 7073;
export const TEST_GITHUB_KEY_FILE = ".local/test-github-app.pem";
export const TEST_GITHUB_WEBHOOK_SECRET = "browser-test-webhook-secret-not-real";

/** Where the load test keeps its data, backup and results (Phase 21 D5, D8). Ignored by git. */
export const LOAD_FOLDER = ".local/load";

/**
 * Refuses anything but the load test's own database: on loopback and named `…_load_test` or
 * `…_load_<name>_test`, so the load tools can never reach a real installation or the shared test
 * database (Phase 21 D10).
 */
export function assertLoadDatabaseUrl(value: string): void {
  assertSafeTestDatabaseUrl(value);
  if (!/_load(_[a-z0-9]+)?_test$/.test(new URL(value).pathname)) {
    throw new Error("The load database name must end in _load_test");
  }
}

/** Refuses an app address that isn't on this machine (Phase 21 D10). */
export function assertLoopbackAppUrl(value: string): void {
  const { hostname } = new URL(value);
  if (!["127.0.0.1", "localhost", "[::1]"].includes(hostname)) {
    throw new Error("The load test only runs against an app on this machine");
  }
}

type LoadTarget = { ownerUrl: string; runtimeUrl: string; fileDirectory: string };

/** The settings every process of a load run shares. Email and virus scanning are off. */
function loadSettings(target: LoadTarget): Record<string, string> {
  assertLoadDatabaseUrl(target.runtimeUrl);
  assertLoadDatabaseUrl(target.ownerUrl);
  return {
    DATABASE_URL: target.runtimeUrl,
    MIGRATION_DATABASE_URL: target.ownerUrl,
    FILE_STORAGE: "disk",
    FILE_DIRECTORY: target.fileDirectory,
    SMTP_HOST: "",
    SMTP_USER: "",
    SMTP_PASSWORD: "",
    CLAMAV_HOST: "",
  };
}

/** Points this process at a load database and its files. Must run before the first getEnv(). */
export function switchToLoadDatabase(target: LoadTarget): void {
  Object.assign(process.env, loadSettings(target));
  if (getEnv().DATABASE_URL !== target.runtimeUrl) {
    throw new Error("Configuration was read before switching to the load database");
  }
}

/**
 * The production build for a load run, at `baseUrl` on this machine. Rate limits stay on, and one
 * proxy is trusted, so each simulated person is counted at their own address (Phase 21 C2).
 */
export function loadProcessEnv(target: LoadTarget, baseUrl: string): NodeJS.ProcessEnv {
  assertLoopbackAppUrl(baseUrl);
  return {
    ...process.env,
    ...loadSettings(target),
    NODE_ENV: "production",
    APP_BASE_URL: baseUrl,
    RATE_LIMITS: "on",
    TRUSTED_PROXY_HOPS: "1",
  };
}

/**
 * npm's own script, for running npm scripts from a test with this Node and no shell (Phase 21 D14a):
 * the one npm is running now, or the one installed beside Node.
 */
export function npmCliPath(): string {
  const running = process.env.npm_execpath;
  return running?.endsWith(".js") ? running : path.join(path.dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js");
}

/** The environment for a PostgreSQL tool: this process's, plus what the tool needs (Phase 20 D27). */
export function toolEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return { ...process.env, ...extra };
}
