import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { afterAll, beforeAll, expect, it } from "vitest";

import { createEmptyTestDatabase, siblingTestDatabase } from "../../helpers/test-database";

/**
 * Phase 20's migration over Phase 19 data: every organization keeps today's defaults (Medium, and
 * the first resolution), nothing is archived, and exactly one default each is enforced (D3, D4).
 */
const urls = siblingTestDatabase("upgrade20");
const PHASE_19_MIGRATIONS = 31;
let client: postgres.Sql;
const folders: string[] = [];

function migrationsUpTo(count: number): string {
  const copy = mkdtempSync(join(tmpdir(), "auralith-migrations-"));
  folders.push(copy);
  cpSync("drizzle/migrations", copy, { recursive: true });
  const journalPath = join(copy, "meta", "_journal.json");
  const journal = JSON.parse(readFileSync(journalPath, "utf8"));
  journal.entries = journal.entries.slice(0, count);
  writeFileSync(journalPath, JSON.stringify(journal));
  return copy;
}

beforeAll(async () => {
  await createEmptyTestDatabase(urls.ownerUrl);
  client = postgres(urls.ownerUrl, { max: 2, onnotice: () => {} });
  await migrate(drizzle(client), { migrationsFolder: migrationsUpTo(PHASE_19_MIGRATIONS) });
});

afterAll(async () => {
  await client?.end();
  for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});

it("backfills one default priority and resolution per organization, and enforces it", async () => {
  const [first] = await client`insert into organizations (name) values ('One') returning id`;
  // A second organization could not exist (one per installation), so the rows are checked per
  // organization id as the migration writes them.
  for (const [rank, name] of [[1, "Highest"], [2, "High"], [3, "Medium"], [4, "Low"]] as const) {
    await client`insert into priorities (organization_id, name, rank) values (${first.id}, ${name}, ${rank})`;
  }
  for (const [rank, name] of [[1, "Done"], [2, "Won't do"]] as const) {
    await client`insert into resolutions (organization_id, name, rank) values (${first.id}, ${name}, ${rank})`;
  }
  await client`insert into link_types (organization_id, built_in, name, outward, inward, "symmetric")
    values (${first.id}, 'blocks', 'Blocks', 'blocks', 'is blocked by', false)`;

  await migrate(drizzle(client), { migrationsFolder: "drizzle/migrations" });

  const priorities = await client`select name, is_default, archived_at, version from priorities order by rank`;
  expect(priorities.filter((row) => row.is_default).map((row) => row.name)).toEqual(["Medium"]);
  expect(priorities.every((row) => row.archived_at === null && row.version === 1)).toBe(true);
  const resolutions = await client`select name, is_default, archived_at, version from resolutions order by rank`;
  expect(resolutions.filter((row) => row.is_default).map((row) => row.name)).toEqual(["Done"]);
  expect(resolutions.every((row) => row.archived_at === null && row.version === 1)).toBe(true);
  const [type] = await client`select archived_at, version from link_types`;
  expect(type).toEqual({ archived_at: null, version: 1 });

  // A second default in one organization is refused.
  await expect(client`update priorities set is_default = true where name = 'High'`).rejects.toThrow(/priorities_default_unique/);
  await expect(client`update resolutions set is_default = true where name = 'Won''t do'`).rejects.toThrow(/resolutions_default_unique/);

  const indexes = await client`select indexname from pg_indexes where tablename = 'audit_events'`;
  expect(indexes.map((row) => row.indexname)).toEqual(
    expect.arrayContaining(["audit_events_actor_time_index", "audit_events_event_time_index"]),
  );
});
