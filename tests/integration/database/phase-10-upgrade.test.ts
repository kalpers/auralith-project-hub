import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { afterAll, beforeAll, expect, it } from "vitest";

import { createEmptyTestDatabase, siblingTestDatabase } from "../../helpers/test-database";

/**
 * Phase 10's migration over Phase 9 data (D21): items, links and history stay as they were, nothing
 * gets custom fields, and the new tables' checks hold: a value's column matches its field's type,
 * an option belongs to its field, one value per single-value field, history accepts custom fields.
 */
const urls = siblingTestDatabase("upgrade10");
const PHASE_4_MIGRATIONS = 5;
const PHASE_9_MIGRATIONS = 17;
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

it("keeps Phase 9 items as they were and enforces the custom field tables' rules", async () => {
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
  await migrate(drizzle(client), { migrationsFolder: migrationsUpTo(PHASE_9_MIGRATIONS) });

  const typeId = async (builtIn: string) =>
    (await client`select id from item_types where built_in = ${builtIn}`)[0].id as string;
  const [priority] = await client`select id from priorities where name = 'Medium'`;
  const insertItem = async (number: number, type: string, parentId: string | null) => {
    const [item] = await client`
      insert into work_items (organization_id, project_id, number, item_type_id, summary, priority_id, reporter_user_id, status_id, rank, parent_id)
      select ${organization.id}, ${project.id}, ${number}, ${await typeId(type)}, ${`Item ${number}`}, ${priority.id}, ${lead.id}, s.id, ${`m${number}`}, ${parentId}
      from workflow_statuses s join workflows w on w.id = s.workflow_id
      where w.project_id = ${project.id} and s.is_initial
      returning id`;
    await client`
      insert into work_item_history (organization_id, project_id, item_id, change_id, actor_user_id, field)
      values (${organization.id}, ${project.id}, ${item.id}, gen_random_uuid(), ${lead.id}, 'created')`;
    return item.id as string;
  };
  const epic = await insertItem(1, "epic", null);
  const story = await insertItem(2, "story", epic);
  const [blocks] = await client`select id from link_types where built_in = 'blocks'`;
  await client`
    insert into work_item_links (organization_id, link_type_id, source_item_id, target_item_id, created_by_user_id)
    values (${organization.id}, ${blocks.id}, ${epic < story ? epic : story}, ${epic < story ? story : epic}, ${lead.id})`;
  const before = {
    items: await client`select id, number, rank, status_id, parent_id, version from work_items order by number`,
    links: await client`select id, source_item_id, target_item_id from work_item_links`,
    history: await client`select id, field from work_item_history order by id`,
  };

  await migrate(drizzle(client), { migrationsFolder: "drizzle/migrations" });

  expect(await client`select id, number, rank, status_id, parent_id, version from work_items order by number`).toEqual(
    before.items,
  );
  expect(await client`select id, source_item_id, target_item_id from work_item_links`).toEqual(before.links);
  expect(await client`select id, field from work_item_history order by id`).toEqual(before.history);
  for (const table of ["custom_fields", "custom_field_options", "project_item_type_fields", "board_card_fields", "work_item_field_values"]) {
    const [{ rows }] = await client`select count(*)::int as rows from ${client(table)}`;
    expect(rows).toBe(0);
  }

  // Fields: names unique per organization without regard to case, types from the list only.
  const field = async (name: string, type: string) =>
    (
      await client`insert into custom_fields (organization_id, name, type) values (${organization.id}, ${name}, ${type}) returning id`
    )[0].id as string;
  const text = await field("Customer", "short-text");
  const choice = await field("Size", "single-choice");
  const other = await field("Colour", "multiple-choice");
  await expect(field("customer", "number")).rejects.toThrow(/custom_fields_name_unique/);
  await expect(field("Odd", "spreadsheet")).rejects.toThrow(/custom_fields_type_check/);
  await expect(field(" ", "number")).rejects.toThrow(/custom_fields_name_check/);
  const option = async (fieldId: string, name: string, position: number) =>
    (
      await client`
        insert into custom_field_options (organization_id, field_id, name, position)
        values (${organization.id}, ${fieldId}, ${name}, ${position}) returning id`
    )[0].id as string;
  const small = await option(choice, "Small", 0);
  const red = await option(other, "Red", 0);
  await expect(option(choice, "small", 1)).rejects.toThrow(/custom_field_options_name_unique/);

  const value = (fieldId: string, fieldType: string, column: string, content: unknown) => client`
    insert into work_item_field_values (organization_id, item_id, field_id, field_type, ${client(column)})
    values (${organization.id}, ${story}, ${fieldId}, ${fieldType}, ${content as string})`;
  // A value's type must be its field's, and use its type's column.
  await expect(value(text, "number", "number_value", "3")).rejects.toThrow(/work_item_field_values_field_fk/);
  await expect(value(text, "short-text", "number_value", "3")).rejects.toThrow(/work_item_field_values_kind_check/);
  await value(text, "short-text", "text_value", "Acme");
  await expect(value(text, "short-text", "text_value", "Again")).rejects.toThrow(/work_item_field_values_single_unique/);
  // An option must be its own field's.
  await expect(value(choice, "single-choice", "option_id", red)).rejects.toThrow(/work_item_field_values_option_fk/);
  await value(choice, "single-choice", "option_id", small);
  await value(other, "multiple-choice", "option_id", red);
  await expect(value(other, "multiple-choice", "option_id", red)).rejects.toThrow(
    /work_item_field_values_option_unique/,
  );

  // Setups and card fields.
  const [taskType] = await client`select id from item_types where built_in = 'task'`;
  await client`
    insert into project_item_type_fields (project_id, item_type_id, field_id, position, required)
    values (${project.id}, ${taskType.id}, ${text}, 0, true)`;
  await expect(
    client`
      insert into project_item_type_fields (project_id, item_type_id, field_id, position)
      values (${project.id}, ${taskType.id}, ${choice}, -1)`,
  ).rejects.toThrow(/project_item_type_fields_position_check/);
  const [board] = await client`select id from boards where project_id = ${project.id}`;
  await expect(
    client`insert into board_card_fields (board_id, field_id, position) values (${board.id}, ${text}, 3)`,
  ).rejects.toThrow(/board_card_fields_position_check/);

  // History accepts custom field rows.
  await client`
    insert into work_item_history (organization_id, project_id, item_id, change_id, actor_user_id, field, to_value)
    values (${organization.id}, ${project.id}, ${story}, gen_random_uuid(), ${lead.id}, 'custom-field', ${JSON.stringify({ fieldId: text, value: "Acme" })}::jsonb)`;
});
