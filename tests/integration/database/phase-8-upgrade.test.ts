import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { afterAll, beforeAll, expect, it } from "vitest";

import { createEmptyTestDatabase, siblingTestDatabase } from "../../helpers/test-database";

/**
 * Phase 8's migration over Phase 7 data (D21): items stay where they were, in the backlog with no
 * estimate; projects count in story points; no board uses a backlog; history keeps every row and
 * takes the new sprint and estimate fields.
 */
const urls = siblingTestDatabase("upgrade8");
const PHASE_4_MIGRATIONS = 5;
const PHASE_7_MIGRATIONS = 14;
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

it("leaves Phase 7 items, boards and history as they were, with the new fields empty", async () => {
  const [organization] = await client`
    insert into organizations (name) values ('Upgrade') returning id`;
  const [lead] = await client`
    insert into users (organization_id, email, name, status)
    values (${organization.id}, 'lead@example.test', 'Lead', 'invited') returning id`;
  const [sbu] = await client`
    insert into sbus (organization_id, name) values (${organization.id}, 'Unit') returning id`;
  const projects: Record<string, string> = {};
  for (const [index, template] of (["scrum", "kanban"] as const).entries()) {
    const [project] = await client`
      insert into projects (organization_id, sbu_id, key, name, lead_user_id, color, template)
      values (${organization.id}, ${sbu.id}, ${`UP${"AB"[index]}`}, ${template}, ${lead.id}, 'teal', ${template})
      returning id`;
    projects[template] = project.id;
  }
  await migrate(drizzle(client), { migrationsFolder: migrationsUpTo(PHASE_7_MIGRATIONS) });

  const [task] = await client`select id from item_types where built_in = 'task'`;
  const [priority] = await client`select id from priorities where name = 'Medium'`;
  for (let number = 1; number <= 3; number += 1) {
    const [item] = await client`
      insert into work_items (organization_id, project_id, number, item_type_id, summary, priority_id, reporter_user_id, status_id, rank)
      select ${organization.id}, ${projects.scrum}, ${number}, ${task.id}, ${`Item ${number}`}, ${priority.id}, ${lead.id}, s.id, ${`m${number}`}
      from workflow_statuses s join workflows w on w.id = s.workflow_id
      where w.project_id = ${projects.scrum} and s.is_initial
      returning id`;
    await client`
      insert into work_item_history (organization_id, project_id, item_id, change_id, actor_user_id, field)
      values (${organization.id}, ${projects.scrum}, ${item.id}, gen_random_uuid(), ${lead.id}, 'created')`;
  }
  const before = await client`select id, number, rank, status_id, version from work_items order by number`;
  const boardsBefore = await client`select id, kind, version from boards order by id`;

  await migrate(drizzle(client), { migrationsFolder: "drizzle/migrations" });

  expect(await client`select id, number, rank, status_id, version from work_items order by number`).toEqual(before);
  const items = await client`select sprint_id, estimate from work_items`;
  expect(items.every((item) => item.sprint_id === null && item.estimate === null)).toBe(true);
  expect((await client`select estimate_unit from projects`).map((row) => row.estimate_unit)).toEqual([
    "points",
    "points",
  ]);
  expect(await client`select id, kind, version from boards order by id`).toEqual(boardsBefore);
  expect((await client`select backlog_enabled from boards`).every((row) => row.backlog_enabled === false)).toBe(true);
  const [{ sprints }] = await client`select count(*)::int as sprints from sprints`;
  expect(sprints).toBe(0);
  const [{ history }] = await client`select count(*)::int as history from work_item_history`;
  expect(history).toBe(3);

  // The new history fields are accepted, and the new checks hold.
  const [item] = before;
  for (const field of ["sprint", "estimate"]) {
    await client`
      insert into work_item_history (organization_id, project_id, item_id, change_id, actor_user_id, field)
      values (${organization.id}, ${projects.scrum}, ${item.id}, gen_random_uuid(), ${lead.id}, ${field})`;
  }
  await expect(client`update work_items set estimate = -1 where id = ${item.id}`).rejects.toThrow(/estimate_check/);
  await expect(
    client`update boards set backlog_enabled = true where project_id = ${projects.scrum}`,
  ).rejects.toThrow(/backlog_check/);
  await client`update boards set backlog_enabled = true where project_id = ${projects.kanban}`;
  const sprint = () => client`
    insert into sprints (organization_id, project_id, name, state, start_date, end_date, started_at, position)
    values (${organization.id}, ${projects.scrum}, 'Running', 'active', '2026-12-01', '2026-12-14', now(), 0)`;
  await sprint();
  await expect(sprint()).rejects.toThrow(/sprints_one_active_unique/);
});
