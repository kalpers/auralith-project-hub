import postgres from "postgres";

import { assertSafeTestDatabaseUrl } from "../../src/config/test-database-url";

/** Drops and recreates the test database, after checking it is one. */
export async function recreateTestDatabase(testUrl: string): Promise<void> {
  assertSafeTestDatabaseUrl(testUrl);
  const adminUrl = new URL(testUrl);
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
