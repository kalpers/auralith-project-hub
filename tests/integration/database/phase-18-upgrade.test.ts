import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { afterAll, beforeAll, expect, it } from "vitest";

import { createEmptyTestDatabase, siblingTestDatabase } from "../../helpers/test-database";

/**
 * Phase 18's migrations over Phase 17 data: projects and items stay as they were, none starts
 * archived or in the trash, the key history tables start empty, and the new rules hold (D1, D6, D7,
 * D19, D20).
 */
const urls = siblingTestDatabase("upgrade18");
const PHASE_4_MIGRATIONS = 5;
const PHASE_17_MIGRATIONS = 28;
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

it("keeps Phase 17 data, starts nothing archived or trashed, and enforces the lifecycle rules", async () => {
  const [organization] = await client`insert into organizations (name) values ('Upgrade') returning id`;
  const [lead] = await client`
    insert into users (organization_id, email, name, status, password_hash)
    values (${organization.id}, 'lead@example.test', 'Lead', 'active', 'x') returning id`;
  const [sbu] = await client`insert into sbus (organization_id, name) values (${organization.id}, 'Unit') returning id`;
  const [project] = await client`
    insert into projects (organization_id, sbu_id, key, name, lead_user_id, color, template)
    values (${organization.id}, ${sbu.id}, 'UPG', 'Scrum', ${lead.id}, 'teal', 'scrum')
    returning id`;
  await migrate(drizzle(client), { migrationsFolder: migrationsUpTo(PHASE_17_MIGRATIONS) });

  const [task] = await client`select id from item_types where built_in = 'task'`;
  const [priority] = await client`select id from priorities where name = 'Medium'`;
  const [item] = await client`
    insert into work_items (organization_id, project_id, number, item_type_id, summary, priority_id, reporter_user_id, status_id, rank)
    select ${organization.id}, ${project.id}, 1, ${task.id}, 'Kept', ${priority.id}, ${lead.id}, s.id, 'm1'
    from workflow_statuses s join workflows w on w.id = s.workflow_id
    where w.project_id = ${project.id} and s.is_initial
    returning id`;
  await client`
    insert into work_item_history (organization_id, project_id, item_id, change_id, actor_user_id, field)
    values (${organization.id}, ${project.id}, ${item.id}, gen_random_uuid(), ${lead.id}, 'created')`;
  const before = {
    projects: await client`select id, key, name, version, created_at from projects order by key`,
    items: await client`select id, number, summary, rank, version, updated_at from work_items order by number`,
  };

  await migrate(drizzle(client), { migrationsFolder: "drizzle/migrations" });

  expect(await client`select id, key, name, version, created_at from projects order by key`).toEqual(before.projects);
  expect(await client`select id, number, summary, rank, version, updated_at from work_items order by number`).toEqual(before.items);
  const [{ archived }] = await client`select count(*)::int as archived from projects where archived_at is not null`;
  const [{ trashed }] = await client`select count(*)::int as trashed from work_items where deleted_at is not null`;
  expect(archived).toBe(0);
  expect(trashed).toBe(0);
  for (const table of ["project_key_history", "item_key_history"]) {
    const [{ rows }] = await client.unsafe(`select count(*)::int as rows from ${table}`);
    expect(rows).toBe(0);
  }

  // Archived: the time and the person go together.
  await expect(client`update projects set archived_at = now() where id = ${project.id}`).rejects.toThrow(/projects_archived_check/);
  await client`update projects set archived_at = now(), archived_by_user_id = ${lead.id} where id = ${project.id}`;
  await client`update projects set archived_at = null, archived_by_user_id = null where id = ${project.id}`;

  // In the trash: the same.
  await expect(client`update work_items set deleted_at = now() where id = ${item.id}`).rejects.toThrow(/work_items_deleted_check/);
  await client`update work_items set deleted_at = now(), deleted_by_user_id = ${lead.id} where id = ${item.id}`;
  await client`update work_items set deleted_at = null, deleted_by_user_id = null where id = ${item.id}`;

  // Old keys: capital letters only, and each is one project's or one item's.
  const oldKey = (key: string) => client`
    insert into project_key_history (organization_id, project_id, old_key) values (${organization.id}, ${project.id}, ${key})`;
  await oldKey("OLD");
  await expect(oldKey("OLD")).rejects.toThrow(/project_key_history_key_unique/);
  await expect(oldKey("old")).rejects.toThrow(/project_key_history_key_check/);
  const oldItemKey = () => client`
    insert into item_key_history (organization_id, item_id, old_project_key, old_number) values (${organization.id}, ${item.id}, 'OLD', 7)`;
  await oldItemKey();
  await expect(oldItemKey()).rejects.toThrow(/item_key_history_key_unique/);

  // The history field list knows the new fields; append-only still holds for the owner's own session.
  const history = (field: string) => client`
    insert into work_item_history (organization_id, project_id, item_id, change_id, actor_user_id, field)
    values (${organization.id}, ${project.id}, ${item.id}, gen_random_uuid(), ${lead.id}, ${field})`;
  await history("moved");
  await history("trashed");
  await expect(history("renamed")).rejects.toThrow(/work_item_history_field_check/);
  await expect(client`update work_item_history set field = 'summary' where item_id = ${item.id}`).rejects.toThrow();
  await expect(client`delete from work_item_history where item_id = ${item.id}`).rejects.toThrow();

  // The purge functions exist and refuse what is not in the trash.
  const [{ purged }] = await client`select purge_trashed_items(array[${item.id}]::uuid[]) as purged`;
  expect(Number(purged)).toBe(0);
  const [{ items }] = await client`select count(*)::int as items from work_items`;
  expect(items).toBe(1);
});
