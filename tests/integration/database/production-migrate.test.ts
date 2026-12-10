import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";

import postgres from "postgres";
import { afterAll, beforeAll, expect, it } from "vitest";

import { toolEnv } from "@/config/tooling-env";
import { migrateDatabase } from "@/db/migrate";

import { createEmptyTestDatabase, siblingTestDatabase } from "../../helpers/test-database";

// Phase 22 D2: the image migrates with drizzle-orm's migrator, development with drizzle-kit. Both
// must give the same schema, history and runtime role grants.

const run = promisify(execFile);
const kit = siblingTestDatabase("kit");
const orm = siblingTestDatabase("orm");
const clients: postgres.Sql[] = [];

function open(url: string): postgres.Sql {
  const client = postgres(url, { max: 1, onnotice: () => {} });
  clients.push(client);
  return client;
}

/** Everything a migration or the role setup can change, in a stable order. */
async function describeDatabase({ ownerUrl, runtimeUrl }: { ownerUrl: string; runtimeUrl: string }) {
  const sql = open(ownerUrl);
  const [columns, constraints, indexes, functions, triggers, grants, history] = await Promise.all([
    sql`select table_schema, table_name, column_name, data_type, is_nullable, column_default
        from information_schema.columns where table_schema in ('public', 'drizzle') order by 1, 2, 3`,
    sql`select conrelid::regclass::text as on_table, conname, pg_get_constraintdef(oid) as definition
        from pg_constraint where connamespace = 'public'::regnamespace order by 1, 2`,
    sql`select tablename, indexname, indexdef from pg_indexes where schemaname = 'public' order by 1, 2`,
    sql`select proname, pg_get_function_identity_arguments(oid) as arguments, md5(prosrc) as body
        from pg_proc where pronamespace = 'public'::regnamespace order by 1, 2`,
    sql`select tgrelid::regclass::text as on_table, tgname from pg_trigger where not tgisinternal order by 1, 2`,
    sql`select table_name, privilege_type from information_schema.role_table_grants
        where grantee = ${decodeURIComponent(new URL(runtimeUrl).username)} order by 1, 2`,
    sql`select hash, created_at from drizzle.__drizzle_migrations order by id`,
  ]);
  return { columns, constraints, indexes, functions, triggers, grants, history };
}

beforeAll(async () => {
  await Promise.all([createEmptyTestDatabase(kit.ownerUrl), createEmptyTestDatabase(orm.ownerUrl)]);
  // drizzle-kit as `npm run db:migrate` runs it, pointed at its own database.
  const env = toolEnv({ MIGRATION_DATABASE_URL: kit.ownerUrl, DATABASE_URL: kit.runtimeUrl });
  await run(process.execPath, [path.join("node_modules", "drizzle-kit", "bin.cjs"), "migrate"], { env });
  await run(process.execPath, [path.join("node_modules", "tsx", "dist", "cli.mjs"), "src/cli/db-roles.ts"], { env });
  await migrateDatabase(orm.ownerUrl, orm.runtimeUrl);
}, 120_000);

afterAll(async () => {
  await Promise.all(clients.map((client) => client.end()));
});

it("gives the same schema, history and grants as drizzle-kit migrate (Phase 22 D2)", async () => {
  const [fromKit, fromOrm] = await Promise.all([describeDatabase(kit), describeDatabase(orm)]);
  expect(fromOrm.history.length).toBeGreaterThan(30);
  expect(fromOrm.grants.length).toBeGreaterThan(0);
  expect(fromOrm).toEqual(fromKit);
});

it("applies nothing the second time, and two runs at once wait for each other", async () => {
  const before = await describeDatabase(orm);
  await Promise.all([migrateDatabase(orm.ownerUrl, orm.runtimeUrl), migrateDatabase(orm.ownerUrl, orm.runtimeUrl)]);
  expect(await describeDatabase(orm)).toEqual(before);
});

it("leaves migrations' bookkeeping to the owner", async () => {
  const runtime = open(orm.runtimeUrl);
  await expect(runtime`select count(*) from drizzle.__drizzle_migrations`).rejects.toThrow(/permission denied/);
});
