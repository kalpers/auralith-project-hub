import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { afterAll, beforeAll, expect, it } from "vitest";

import { createEmptyTestDatabase, siblingTestDatabase } from "../../helpers/test-database";

/**
 * Phase 19's migration over Phase 18 data: projects and items stay as they were, the import tables
 * start empty, and their rules hold (Phase 19 D20, D24).
 */
const urls = siblingTestDatabase("upgrade19");
const PHASE_4_MIGRATIONS = 5;
const PHASE_18_MIGRATIONS = 30;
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
  await migrate(drizzle(client), { migrationsFolder: migrationsUpTo(PHASE_4_MIGRATIONS) });
});

afterAll(async () => {
  await client?.end();
  for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});

it("keeps Phase 18 data, starts with no imports, and enforces the import rules", async () => {
  const [organization] = await client`insert into organizations (name) values ('Upgrade') returning id`;
  const [lead] = await client`
    insert into users (organization_id, email, name, status, password_hash)
    values (${organization.id}, 'lead@example.test', 'Lead', 'active', 'x') returning id`;
  const [sbu] = await client`insert into sbus (organization_id, name) values (${organization.id}, 'Unit') returning id`;
  const [project] = await client`
    insert into projects (organization_id, sbu_id, key, name, lead_user_id, color, template)
    values (${organization.id}, ${sbu.id}, 'UPG', 'Scrum', ${lead.id}, 'teal', 'scrum')
    returning id`;
  await migrate(drizzle(client), { migrationsFolder: migrationsUpTo(PHASE_18_MIGRATIONS) });

  const [task] = await client`select id from item_types where built_in = 'task'`;
  const [priority] = await client`select id from priorities where name = 'Medium'`;
  const [item] = await client`
    insert into work_items (organization_id, project_id, number, item_type_id, summary, priority_id, reporter_user_id, status_id, rank)
    select ${organization.id}, ${project.id}, 1, ${task.id}, 'Kept', ${priority.id}, ${lead.id}, s.id, 'm1'
    from workflow_statuses s join workflows w on w.id = s.workflow_id
    where w.project_id = ${project.id} and s.is_initial
    returning id`;
  const before = {
    projects: await client`select id, key, name, version, created_at from projects order by key`,
    items: await client`select id, number, summary, rank, version, updated_at from work_items order by number`,
  };

  await migrate(drizzle(client), { migrationsFolder: "drizzle/migrations" });

  expect(await client`select id, key, name, version, created_at from projects order by key`).toEqual(before.projects);
  expect(await client`select id, number, summary, rank, version, updated_at from work_items order by number`).toEqual(before.items);
  for (const table of ["import_runs", "import_run_problems", "import_run_items"]) {
    const [{ rows }] = await client.unsafe(`select count(*)::int as rows from ${table}`);
    expect(rows).toBe(0);
  }

  const run = (state: string) => client`
    insert into import_runs (organization_id, project_id, started_by_user_id, state, header, row_count)
    values (${organization.id}, ${project.id}, ${lead.id}, ${state}, '["Summary"]'::jsonb, 1)
    returning id`;
  await expect(run("bogus")).rejects.toThrow(/import_runs_state_check/);
  const [made] = await run("uploaded");
  await expect(client`update import_runs set created = -1 where id = ${made.id}`).rejects.toThrow(/import_runs_counts_check/);
  await client`insert into import_run_problems (run_id, row_number, column_index, code) values (${made.id}, 2, 0, 'missing-summary')`;
  await expect(
    client`insert into import_run_problems (run_id, row_number, column_index, code) values (${made.id}, 0, 0, 'x')`,
  ).rejects.toThrow(/import_run_problems_row_check/);
  await client`insert into import_run_items (run_id, row_number, item_id) values (${made.id}, 1, ${item.id})`;
  // An item is one row's result at most.
  const [second] = await run("uploaded");
  await expect(
    client`insert into import_run_items (run_id, row_number, item_id) values (${second.id}, 1, ${item.id})`,
  ).rejects.toThrow(/import_run_items_item_unique/);

  // Deleting a run takes its problems and results with it; the item stays.
  await client`delete from import_runs where id = ${made.id}`;
  const [{ left }] = await client`select count(*)::int as left from import_run_problems`;
  expect(left).toBe(0);
  const [{ items }] = await client`select count(*)::int as items from work_items`;
  expect(items).toBe(1);
});
