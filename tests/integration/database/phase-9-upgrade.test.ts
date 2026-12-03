import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { afterAll, beforeAll, expect, it } from "vitest";

import { BUILT_IN_LINK_TYPES } from "@/modules/work-items/item-rules";

import { createEmptyTestDatabase, siblingTestDatabase } from "../../helpers/test-database";

/**
 * Phase 9's migrations over Phase 8 data (D23): built-in Epic types move to the epic level and added
 * types keep theirs; the link types are seeded; items, subtasks under epics and history stay as they
 * were; the new checks hold.
 */
const urls = siblingTestDatabase("upgrade9");
const PHASE_4_MIGRATIONS = 5;
const PHASE_8_MIGRATIONS = 15;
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
  client = postgres(urls.ownerUrl, { max: 1, onnotice: () => {} });
  await migrate(drizzle(client), { migrationsFolder: migrationsUpTo(PHASE_4_MIGRATIONS) });
});

afterAll(async () => {
  await client?.end();
  for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});

it("moves Epic to its own level, seeds link types and keeps Phase 8 items as they were", async () => {
  const [organization] = await client`
    insert into organizations (name) values ('Upgrade') returning id`;
  const [lead] = await client`
    insert into users (organization_id, email, name, status)
    values (${organization.id}, 'lead@example.test', 'Lead', 'invited') returning id`;
  const [sbu] = await client`
    insert into sbus (organization_id, name) values (${organization.id}, 'Unit') returning id`;
  const [project] = await client`
    insert into projects (organization_id, sbu_id, key, name, lead_user_id, color, template)
    values (${organization.id}, ${sbu.id}, 'UPG', 'Scrum', ${lead.id}, 'teal', 'scrum')
    returning id`;
  await migrate(drizzle(client), { migrationsFolder: migrationsUpTo(PHASE_8_MIGRATIONS) });

  // An added standard type, which must stay standard.
  await client`
    insert into item_types (organization_id, name, icon, level) values (${organization.id}, 'Spike', 'idea', 'standard')`;
  const typeId = async (builtIn: string) =>
    (await client`select id from item_types where built_in = ${builtIn}`)[0].id as string;
  const [priority] = await client`select id from priorities where name = 'Medium'`;
  const insertItem = async (number: number, type: string, parentId: string | null) => {
    const [item] = await client`
      insert into work_items (organization_id, project_id, number, item_type_id, summary, priority_id, reporter_user_id, status_id, rank, parent_id, due_date)
      select ${organization.id}, ${project.id}, ${number}, ${await typeId(type)}, ${`Item ${number}`}, ${priority.id}, ${lead.id}, s.id, ${`m${number}`}, ${parentId}, '2026-12-20'
      from workflow_statuses s join workflows w on w.id = s.workflow_id
      where w.project_id = ${project.id} and s.is_initial
      returning id`;
    await client`
      insert into work_item_history (organization_id, project_id, item_id, change_id, actor_user_id, field)
      values (${organization.id}, ${project.id}, ${item.id}, gen_random_uuid(), ${lead.id}, 'created')`;
    return item.id as string;
  };
  const epic = await insertItem(1, "epic", null);
  // Phase 8 allowed a subtask under an epic, which was a standard item then (D2).
  await insertItem(2, "subtask", epic);
  const story = await insertItem(3, "story", null);
  const before = await client`select id, number, rank, status_id, parent_id, version from work_items order by number`;

  await migrate(drizzle(client), { migrationsFolder: "drizzle/migrations" });

  expect(await client`select id, number, rank, status_id, parent_id, version from work_items order by number`).toEqual(
    before,
  );
  const levels = await client`select name, level from item_types order by name`;
  expect(levels).toContainEqual({ name: "Epic", level: "epic" });
  expect(levels).toContainEqual({ name: "Story", level: "standard" });
  expect(levels).toContainEqual({ name: "Spike", level: "standard" });
  expect(levels).toContainEqual({ name: "Subtask", level: "subtask" });
  expect((await client`select start_date from work_items`).every((row) => row.start_date === null)).toBe(true);
  const [{ history }] = await client`select count(*)::int as history from work_item_history`;
  expect(history).toBe(3);

  const links = await client`select built_in, name, outward, inward, "symmetric", organization_id from link_types`;
  expect(links).toHaveLength(BUILT_IN_LINK_TYPES.length);
  for (const type of BUILT_IN_LINK_TYPES) {
    expect(links).toContainEqual({
      built_in: type.builtIn,
      name: type.name,
      outward: type.outward,
      inward: type.inward,
      symmetric: type.symmetric,
      organization_id: organization.id,
    });
  }

  // The new history fields are accepted, and the new checks hold.
  for (const field of ["parent", "link", "startDate"]) {
    await client`
      insert into work_item_history (organization_id, project_id, item_id, change_id, actor_user_id, field)
      values (${organization.id}, ${project.id}, ${story}, gen_random_uuid(), ${lead.id}, ${field})`;
  }
  await expect(
    client`update work_items set start_date = '2026-12-21' where id = ${story}`,
  ).rejects.toThrow(/work_items_dates_check/);
  await client`update work_items set start_date = '2026-12-20' where id = ${story}`;
  const [blocks] = await client`select id from link_types where built_in = 'blocks'`;
  const link = (source: string, target: string) => client`
    insert into work_item_links (organization_id, link_type_id, source_item_id, target_item_id, created_by_user_id)
    values (${organization.id}, ${blocks.id}, ${source}, ${target}, ${lead.id})`;
  await expect(link(story, story)).rejects.toThrow(/work_item_links_self_check/);
  await link(story, epic);
  await expect(link(story, epic)).rejects.toThrow(/work_item_links_unique/);
  await expect(
    client`insert into item_types (organization_id, name, icon, level) values (${organization.id}, 'Bad', 'idea', 'theme')`,
  ).rejects.toThrow(/item_types_level_check/);
});
