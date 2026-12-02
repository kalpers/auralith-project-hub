import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";

import { assertSafeTestDatabaseUrl } from "../../src/config/test-database-url";
import {
  requireTestDatabaseUrl,
  requireTestMigrationDatabaseUrl,
} from "../../src/config/tooling-env";
import { applyRoles } from "../../src/db/roles";

export async function migrateTestDatabase(ownerUrl: string): Promise<void> {
  assertSafeTestDatabaseUrl(ownerUrl);
  const client = postgres(ownerUrl, { max: 1, connect_timeout: 10, onnotice: () => {} });

  try {
    await migrate(drizzle(client), { migrationsFolder: "drizzle/migrations" });
  } finally {
    await client.end();
  }
}

/** Drops and recreates a test database as its owner, after checking it is one. */
export async function createEmptyTestDatabase(ownerUrl: string): Promise<void> {
  assertSafeTestDatabaseUrl(ownerUrl);
  const adminUrl = new URL(ownerUrl);
  const name = adminUrl.pathname.slice(1);
  adminUrl.pathname = "/postgres";
  const client = postgres(adminUrl.toString(), { max: 1, connect_timeout: 10, onnotice: () => {} });

  try {
    await client`drop database if exists ${client(name)} with (force)`;
    await client`create database ${client(name)}`;
  } finally {
    await client.end();
  }
}

/** Owner and runtime URLs for another test database beside the shared one, such as `_seed_test`. */
export function siblingTestDatabase(suffix: string): { ownerUrl: string; runtimeUrl: string } {
  const rename = (value: string) => {
    const url = new URL(value);
    url.pathname = url.pathname.replace(/_test$/, `_${suffix}_test`);
    return url.toString();
  };
  return {
    ownerUrl: rename(requireTestMigrationDatabaseUrl()),
    runtimeUrl: rename(requireTestDatabaseUrl()),
  };
}

/** Creates an empty, migrated test database with the runtime role set up. */
export async function prepareTestDatabase(urls: { ownerUrl: string; runtimeUrl: string }): Promise<void> {
  await createEmptyTestDatabase(urls.ownerUrl);
  await migrateTestDatabase(urls.ownerUrl);
  await applyRoles(urls.ownerUrl, urls.runtimeUrl);
}

/**
 * Recreates the test database as the owner, migrates it and sets up the runtime role, which the
 * tests then use (Phase 1 D6).
 */
export async function recreateTestDatabase(): Promise<void> {
  await prepareTestDatabase({
    ownerUrl: requireTestMigrationDatabaseUrl(),
    runtimeUrl: requireTestDatabaseUrl(),
  });
}
