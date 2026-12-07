import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { afterAll, beforeAll, expect, it } from "vitest";

import { createEmptyTestDatabase, siblingTestDatabase } from "../../helpers/test-database";

/**
 * Phase 16's migration over Phase 15 data: items, history and comments stay as they were, the new
 * indexes exist, the dashboard tables start empty, and their rules hold (D14, D15, D18, D28, D32).
 */
const urls = siblingTestDatabase("upgrade16");
const PHASE_4_MIGRATIONS = 5;
const PHASE_15_MIGRATIONS = 26;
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

it("keeps Phase 15 data, adds the indexes, starts dashboards empty, and enforces their rules", async () => {
  const [organization] = await client`
    insert into organizations (name) values ('Upgrade') returning id`;
  const [lead] = await client`
    insert into users (organization_id, email, name, status, password_hash)
    values (${organization.id}, 'lead@example.test', 'Lead', 'active', 'x') returning id`;
  const [other] = await client`
    insert into users (organization_id, email, name, status, password_hash)
    values (${organization.id}, 'other@example.test', 'Other', 'active', 'x') returning id`;
  const [sbu] = await client`
    insert into sbus (organization_id, name) values (${organization.id}, 'Unit') returning id`;
  const [project] = await client`
    insert into projects (organization_id, sbu_id, key, name, lead_user_id, color, template)
    values (${organization.id}, ${sbu.id}, 'UPG', 'Scrum', ${lead.id}, 'teal', 'scrum')
    returning id`;
  await migrate(drizzle(client), { migrationsFolder: migrationsUpTo(PHASE_15_MIGRATIONS) });
  const [task] = await client`select id from item_types where built_in = 'task'`;
  const [priority] = await client`select id from priorities where name = 'Medium'`;
  const [item] = await client`
    insert into work_items (organization_id, project_id, number, item_type_id, summary, priority_id, reporter_user_id, status_id, rank)
    select ${organization.id}, ${project.id}, 1, ${task.id}, 'Kept', ${priority.id}, ${lead.id}, s.id, 'm1'
    from workflow_statuses s join workflows w on w.id = s.workflow_id
    where w.project_id = ${project.id} and s.is_initial
    returning id`;
  await client`
    insert into work_item_history (organization_id, project_id, item_id, actor_user_id, change_id, field, from_value, to_value)
    values (${organization.id}, ${project.id}, ${item.id}, ${lead.id}, gen_random_uuid(), 'estimate', 'null'::jsonb, '3'::jsonb)`;
  await client`
    insert into item_comments (organization_id, project_id, item_id, author_user_id, body, body_schema)
    values (${organization.id}, ${project.id}, ${item.id}, ${lead.id}, '{"type":"doc","content":[]}'::jsonb, 2)`;
  const before = {
    items: await client`select id, number, rank, version, updated_at from work_items order by number`,
    history: await client`select id, field, from_value, to_value, occurred_at from work_item_history order by id`,
    comments: await client`select id, body, created_at from item_comments order by id`,
  };

  await migrate(drizzle(client), { migrationsFolder: "drizzle/migrations" });

  expect(await client`select id, number, rank, version, updated_at from work_items order by number`).toEqual(before.items);
  expect(await client`select id, field, from_value, to_value, occurred_at from work_item_history order by id`).toEqual(
    before.history,
  );
  expect(await client`select id, body, created_at from item_comments order by id`).toEqual(before.comments);
  for (const table of ["dashboards", "dashboard_shares", "dashboard_gadgets"]) {
    const [{ rows }] = await client`select count(*)::int as rows from ${client(table)}`;
    expect(rows).toBe(0);
  }
  const indexes = await client`
    select indexname from pg_indexes
    where indexname in ('work_item_history_project_index', 'item_comments_project_index') order by indexname`;
  expect(indexes.map((row) => row.indexname)).toEqual(["item_comments_project_index", "work_item_history_project_index"]);

  // Dashboards: names unique per owner regardless of case, sane descriptions and layouts.
  const dashboard = (owner: string, name: string, layout = 2) => client`
    insert into dashboards (organization_id, owner_user_id, name, layout)
    values (${organization.id}, ${owner}, ${name}, ${layout}) returning id`;
  const [board] = await dashboard(lead.id, "Team");
  await expect(dashboard(lead.id, "TEAM")).rejects.toThrow(/dashboards_name_unique/);
  await dashboard(other.id, "Team");
  await expect(dashboard(lead.id, "  ")).rejects.toThrow(/dashboards_name_check/);
  await expect(dashboard(lead.id, "x".repeat(101))).rejects.toThrow(/dashboards_name_check/);
  await expect(dashboard(lead.id, "Wide", 4)).rejects.toThrow(/dashboards_layout_check/);
  await expect(client`update dashboards set description = ${"d".repeat(501)} where id = ${board.id}`).rejects.toThrow(
    /dashboards_description_check/,
  );

  // Shares: exactly one target each, once.
  await client`insert into dashboard_shares (organization_id, dashboard_id, project_id) values (${organization.id}, ${board.id}, ${project.id})`;
  await expect(
    client`insert into dashboard_shares (organization_id, dashboard_id, project_id) values (${organization.id}, ${board.id}, ${project.id})`,
  ).rejects.toThrow(/dashboard_shares_project_unique/);
  await expect(
    client`insert into dashboard_shares (organization_id, dashboard_id, project_id, sbu_id) values (${organization.id}, ${board.id}, ${project.id}, ${sbu.id})`,
  ).rejects.toThrow(/dashboard_shares_target_check/);
  await expect(client`insert into dashboard_shares (organization_id, dashboard_id) values (${organization.id}, ${board.id})`).rejects.toThrow(
    /dashboard_shares_target_check/,
  );

  // Gadgets: known types, columns 0 to 2, settings an object of bounded size.
  const gadget = (type: string, column: number, settings: string) => client`
    insert into dashboard_gadgets (organization_id, dashboard_id, type, "column", position, settings)
    values (${organization.id}, ${board.id}, ${type}, ${column}, 0, ${settings}::jsonb)`;
  await gadget("text-note", 0, '{"text":"Hi"}');
  await expect(gadget("iframe", 0, "{}")).rejects.toThrow(/dashboard_gadgets_type_check/);
  await expect(gadget("text-note", 3, "{}")).rejects.toThrow(/dashboard_gadgets_column_check/);
  await expect(gadget("text-note", 0, "[]")).rejects.toThrow(/dashboard_gadgets_settings_check/);
  await expect(gadget("text-note", 0, JSON.stringify({ text: "x".repeat(20_001) }))).rejects.toThrow(/dashboard_gadgets_settings_check/);

  // Deleting a dashboard takes its shares and gadgets with it.
  await client`delete from dashboards where id = ${board.id}`;
  const [{ left }] = await client`
    select (select count(*) from dashboard_shares) + (select count(*) from dashboard_gadgets) as left`;
  expect(Number(left)).toBe(0);
});
