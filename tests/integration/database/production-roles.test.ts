import postgres from "postgres";
import { afterAll, beforeAll, expect, it } from "vitest";

import { assertSafeTestDatabaseUrl } from "@/config/test-database-url";
import { requireTestMigrationDatabaseUrl } from "@/config/tooling-env";
import { migrateDatabase } from "@/db/migrate";

// Phase 22: in production the schema owner is not a superuser, only CREATEROLE (deploy/compose.yml,
// RDS). Migrations must set up the runtime role on every run, not only the first.

const OWNER = "auralith_projects_plain_owner_test";
const RUNTIME = "auralith_projects_plain_runtime_test";
const DATABASE = "auralith_projects_plain_owner_test";

const superuserUrl = requireTestMigrationDatabaseUrl();
const urlFor = (role: string, password: string, database: string) => {
  const url = new URL(superuserUrl);
  url.username = role;
  url.password = password;
  url.pathname = `/${database}`;
  assertSafeTestDatabaseUrl(url.toString());
  return url.toString();
};
const ownerUrl = urlFor(OWNER, "plain_owner_password", DATABASE);
const runtimeUrl = urlFor(RUNTIME, "plain_runtime_password", DATABASE);

let admin: postgres.Sql;

async function dropAll() {
  await admin`drop database if exists ${admin(DATABASE)} with (force)`;
  await admin`drop role if exists ${admin(RUNTIME)}`;
  await admin`drop role if exists ${admin(OWNER)}`;
}

beforeAll(async () => {
  // The test cluster's owner is a superuser, standing in for the container's or RDS's master.
  const url = new URL(superuserUrl);
  url.pathname = "/postgres";
  admin = postgres(url.toString(), { max: 1, onnotice: () => {} });
  await dropAll();
  // As deploy/postgres-init/10-owner.sh and the AWS guide's step 7 make it.
  await admin.unsafe(`create role ${OWNER} with login nosuperuser createrole nocreatedb password 'plain_owner_password'`);
  await admin.unsafe(`create database ${DATABASE} with owner ${OWNER}`);
  await admin.unsafe(`revoke all on database ${DATABASE} from public`);
}, 60_000);

afterAll(async () => {
  await dropAll();
  await admin?.end();
});

it("migrates and sets up the runtime role again and again as an owner without superuser", async () => {
  expect(await migrateDatabase(ownerUrl, runtimeUrl)).toEqual({ runtimeRole: RUNTIME, created: true });
  expect(await migrateDatabase(ownerUrl, runtimeUrl)).toEqual({ runtimeRole: RUNTIME, created: false });

  const [role] = await admin`
    select rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls, rolinherit, rolcanlogin
    from pg_roles where rolname = ${RUNTIME}`;
  expect(role).toEqual({
    rolsuper: false,
    rolcreatedb: false,
    rolcreaterole: false,
    rolreplication: false,
    rolbypassrls: false,
    rolinherit: false,
    rolcanlogin: true,
  });
  const runtime = postgres(runtimeUrl, { max: 1, onnotice: () => {} });
  try {
    expect(await runtime`select count(*)::int as count from organizations`).toEqual([{ count: 0 }]);
  } finally {
    await runtime.end();
  }
}, 120_000);

it("refuses a runtime role that a superuser gave more than it needs", async () => {
  await admin.unsafe(`alter role ${RUNTIME} with createdb`);
  await expect(migrateDatabase(ownerUrl, runtimeUrl)).rejects.toThrow(/must not have CREATEDB/);
  await admin.unsafe(`alter role ${RUNTIME} with nocreatedb`);
  await expect(migrateDatabase(ownerUrl, runtimeUrl)).resolves.toEqual({ runtimeRole: RUNTIME, created: false });
});
