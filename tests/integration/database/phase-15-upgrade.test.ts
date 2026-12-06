import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { afterAll, beforeAll, expect, it } from "vitest";

import { createEmptyTestDatabase, siblingTestDatabase } from "../../helpers/test-database";

/**
 * Phase 15's migration over Phase 14 data: items, history and bulk edit rows stay as they were,
 * the new tables start empty, the widened checks accept the new history fields and skip reason
 * and still refuse unknown ones, and the new tables' rules hold.
 */
const urls = siblingTestDatabase("upgrade15");
const PHASE_4_MIGRATIONS = 5;
const PHASE_14_MIGRATIONS = 25;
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

it("keeps Phase 14 data, starts the new tables empty, and enforces their rules", async () => {
  const [organization] = await client`
    insert into organizations (name) values ('Upgrade') returning id`;
  const [lead] = await client`
    insert into users (organization_id, email, name, status, password_hash)
    values (${organization.id}, 'lead@example.test', 'Lead', 'active', 'x') returning id`;
  const [sbu] = await client`
    insert into sbus (organization_id, name) values (${organization.id}, 'Unit') returning id`;
  const [project] = await client`
    insert into projects (organization_id, sbu_id, key, name, lead_user_id, color, template)
    values (${organization.id}, ${sbu.id}, 'UPG', 'Scrum', ${lead.id}, 'teal', 'scrum')
    returning id`;
  const [other] = await client`
    insert into projects (organization_id, sbu_id, key, name, lead_user_id, color, template)
    values (${organization.id}, ${sbu.id}, 'OTH', 'Other', ${lead.id}, 'teal', 'basic')
    returning id`;
  // Later migrations seed types, priorities and workflows for what exists.
  await migrate(drizzle(client), { migrationsFolder: migrationsUpTo(PHASE_14_MIGRATIONS) });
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
    values (${organization.id}, ${project.id}, ${item.id}, ${lead.id}, gen_random_uuid(), 'labels', '[]'::jsonb, '["a"]'::jsonb)`;
  const [job] = await client`
    insert into background_jobs (organization_id, kind, status, input, finished_at)
    values (${organization.id}, 'items.bulk-edit', 'succeeded', '{}'::jsonb, now()) returning id`;
  await client`
    insert into bulk_edit_items (job_id, organization_id, item_id, position, outcome, reason)
    values (${job.id}, ${organization.id}, ${item.id}, 0, 'skipped', 'not-allowed')`;
  const before = {
    items: await client`select id, number, rank, version, updated_at from work_items order by number`,
    history: await client`select id, field, from_value, to_value from work_item_history order by id`,
    bulk: await client`select job_id, item_id, outcome, reason from bulk_edit_items`,
  };

  await migrate(drizzle(client), { migrationsFolder: "drizzle/migrations" });

  expect(await client`select id, number, rank, version, updated_at from work_items order by number`).toEqual(before.items);
  expect(await client`select id, field, from_value, to_value from work_item_history order by id`).toEqual(before.history);
  expect(await client`select job_id, item_id, outcome, reason from bulk_edit_items`).toEqual(before.bulk);
  for (const table of ["project_components", "project_versions", "work_item_components", "work_item_versions"]) {
    const [{ rows }] = await client`select count(*)::int as rows from ${client(table)}`;
    expect(rows).toBe(0);
  }

  // The widened checks take the new values and still refuse others.
  const history = (field: string) => client`
    insert into work_item_history (organization_id, project_id, item_id, actor_user_id, change_id, field, from_value, to_value)
    values (${organization.id}, ${project.id}, ${item.id}, ${lead.id}, gen_random_uuid(), ${field}, '[]'::jsonb, '[]'::jsonb)`;
  for (const field of ["components", "fixVersions", "affectsVersions"]) await history(field);
  await expect(history("versions")).rejects.toThrow(/work_item_history_field_check/);
  await client`
    insert into bulk_edit_items (job_id, organization_id, item_id, position, outcome, reason)
    values (${job.id}, ${organization.id}, ${item.id}, 0, 'skipped', 'subtask-versions')
    on conflict (job_id, item_id) do update set reason = excluded.reason`;
  await expect(client`
    update bulk_edit_items set reason = 'made-up' where job_id = ${job.id}`).rejects.toThrow(/bulk_edit_items_reason_check/);

  // Versions: names unique per project regardless of case while not deleted, sane dates and states.
  const version = (projectId: string, name: string) => client`
    insert into project_versions (organization_id, project_id, name) values (${organization.id}, ${projectId}, ${name}) returning id`;
  const [first] = await version(project.id, "Beta");
  await expect(version(project.id, "BETA")).rejects.toThrow(/project_versions_name_unique/);
  await version(other.id, "Beta");
  await client`update project_versions set deleted_at = now() where id = ${first.id}`;
  const [again] = await version(project.id, "beta");
  await expect(version(project.id, "   ")).rejects.toThrow(/project_versions_name_check/);
  await expect(client`
    insert into project_versions (organization_id, project_id, name, start_date, release_date)
    values (${organization.id}, ${project.id}, 'Dates', '2027-02-01', '2027-01-01')`).rejects.toThrow(/project_versions_dates_check/);
  await expect(client`update project_versions set state = 'shipped', released_at = now() where id = ${again.id}`).rejects.toThrow(/project_versions_state_check/);
  await expect(client`update project_versions set state = 'released' where id = ${again.id}`).rejects.toThrow(/project_versions_released_check/);
  await client`update project_versions set state = 'released', released_at = now() where id = ${again.id}`;

  // Item links: one row per item, version and kind; kinds are fix or affects.
  await client`insert into work_item_versions (item_id, version_id, kind) values (${item.id}, ${again.id}, 'fix')`;
  await client`insert into work_item_versions (item_id, version_id, kind) values (${item.id}, ${again.id}, 'affects')`;
  await expect(client`insert into work_item_versions (item_id, version_id, kind) values (${item.id}, ${again.id}, 'fix')`).rejects.toThrow(/pkey|_pk/);
  await expect(client`insert into work_item_versions (item_id, version_id, kind) values (${item.id}, ${again.id}, 'other')`).rejects.toThrow(
    /work_item_versions_kind_check/,
  );

  // Components: names unique per project regardless of case, and real people as default assignees.
  const [part] = await client`
    insert into project_components (organization_id, project_id, name, default_assignee_user_id)
    values (${organization.id}, ${project.id}, 'Web', ${lead.id}) returning id`;
  await expect(client`
    insert into project_components (organization_id, project_id, name) values (${organization.id}, ${project.id}, 'WEB')`).rejects.toThrow(
    /project_components_name_unique/,
  );
  await expect(client`
    insert into project_components (organization_id, project_id, name, default_assignee_user_id)
    values (${organization.id}, ${project.id}, 'Ghost', gen_random_uuid())`).rejects.toThrow(/foreign key/);
  await client`insert into work_item_components (item_id, component_id) values (${item.id}, ${part.id})`;
  await expect(client`insert into work_item_components (item_id, component_id) values (${item.id}, ${part.id})`).rejects.toThrow(/pkey|_pk/);
});
