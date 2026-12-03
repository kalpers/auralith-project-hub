import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { afterAll, beforeAll, expect, it } from "vitest";

import {
  DEFAULT_RESOLUTIONS,
  starterDefinition,
  TEMPLATE_STARTERS,
  validateWorkflow,
  type WorkflowDefinition,
} from "@/modules/workflows/workflow-rules";

import { createEmptyTestDatabase, siblingTestDatabase } from "../../helpers/test-database";

/**
 * Phase 6's migrations over Phase 5 data (Phase 6 D20, Phase 5 C1): existing organizations get the
 * resolutions, existing projects their template's starter workflow as version 1, and existing items
 * the initial status, with no history rows.
 */
const urls = siblingTestDatabase("upgrade6");
const PHASE_4_MIGRATIONS = 5;
const PHASE_5_MIGRATIONS = 7;
let client: postgres.Sql;
const folders: string[] = [];

/** The migrations folder as it stood after the first `count` migrations. */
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

it("gives Phase 5 projects their starter workflow and items their initial status", async () => {
  const [organization] = await client`
    insert into organizations (name) values ('Upgrade') returning id`;
  const [lead] = await client`
    insert into users (organization_id, email, name, status)
    values (${organization.id}, 'lead@example.test', 'Lead', 'invited') returning id`;
  const [sbu] = await client`
    insert into sbus (organization_id, name) values (${organization.id}, 'Unit') returning id`;
  const templates = ["scrum", "kanban", "basic"] as const;
  const projects: Record<string, string> = {};
  for (const [index, template] of templates.entries()) {
    const [project] = await client`
      insert into projects (organization_id, sbu_id, key, name, lead_user_id, color, template)
      values (${organization.id}, ${sbu.id}, ${`UP${"ABC"[index]}`}, ${template}, ${lead.id}, 'teal', ${template})
      returning id`;
    projects[template] = project.id;
  }
  // Phase 5 seeds the types and priorities; then the projects get items and a subtask.
  await migrate(drizzle(client), { migrationsFolder: migrationsUpTo(PHASE_5_MIGRATIONS) });
  const [task] = await client`select id from item_types where built_in = 'task'`;
  const [subtask] = await client`select id from item_types where built_in = 'subtask'`;
  const [priority] = await client`select id from priorities where name = 'Medium'`;
  const items: Record<string, string> = {};
  for (const [index, template] of templates.entries()) {
    const [item] = await client`
      insert into work_items (organization_id, project_id, number, item_type_id, summary, priority_id, reporter_user_id)
      values (${organization.id}, ${projects[template]}, 1, ${task.id}, ${`Item ${index}`}, ${priority.id}, ${lead.id})
      returning id`;
    items[template] = item.id;
  }
  await client`
    insert into work_items (organization_id, project_id, number, item_type_id, summary, priority_id, reporter_user_id, parent_id)
    values (${organization.id}, ${projects.scrum}, 2, ${subtask.id}, 'Sub', ${priority.id}, ${lead.id}, ${items.scrum})`;

  await migrate(drizzle(client), { migrationsFolder: "drizzle/migrations" });

  const resolutions = await client`
    select name from resolutions where organization_id = ${organization.id} order by rank`;
  expect(resolutions.map((row) => row.name)).toEqual([...DEFAULT_RESOLUTIONS]);

  for (const template of templates) {
    const [workflow] = await client`
      select id, published_version, version, draft from workflows where project_id = ${projects[template]}`;
    expect(workflow).toMatchObject({ published_version: 1, version: 1, draft: null });
    const statuses = await client`
      select id, name, category, position, is_initial from workflow_statuses
      where workflow_id = ${workflow.id} order by position`;
    const starter = starterDefinition(TEMPLATE_STARTERS[template]);
    expect(statuses.map((s) => ({ name: s.name, category: s.category }))).toEqual(
      starter.statuses.map((s) => ({ name: s.name, category: s.category })),
    );
    expect(statuses.filter((s) => s.is_initial).map((s) => s.name)).toEqual([starter.statuses[0].name]);
    const transitions = await client`
      select from_status_id, to_status_id, name, permission, required_fields from workflow_transitions
      where workflow_id = ${workflow.id}`;
    expect(transitions).toHaveLength(statuses.length);
    expect(transitions.every((t) => t.from_status_id === null && t.name === "" && t.permission === null)).toBe(true);

    const [snapshot] = await client`
      select version, definition, published_by_user_id from workflow_versions where workflow_id = ${workflow.id}`;
    expect(snapshot).toMatchObject({ version: 1, published_by_user_id: null });
    const definition = snapshot.definition as WorkflowDefinition;
    expect(validateWorkflow(definition)).toEqual([]);
    expect(definition.initial).toBe(statuses[0].id);
    expect(definition.statuses).toEqual(
      statuses.map((s) => ({ id: s.id, name: s.name, category: s.category })),
    );
    expect(definition.transitions).toEqual(
      statuses.map((s) => ({ from: null, to: s.id, name: "", permission: null, requiredFields: [] })),
    );

    const [item] = await client`select status_id, resolution_id from work_items where id = ${items[template]}`;
    expect(item).toEqual({ status_id: statuses[0].id, resolution_id: null });
  }
  const [missing] = await client`select count(*)::int as n from work_items where status_id is null`;
  expect(missing.n).toBe(0);
  const [history] = await client`select count(*)::int as n from work_item_history`;
  expect(history.n).toBe(0);
});
