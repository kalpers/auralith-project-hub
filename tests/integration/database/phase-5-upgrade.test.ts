import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { afterAll, beforeAll, expect, it } from "vitest";

import {
  BUILT_IN_TYPES,
  DEFAULT_PRIORITIES,
  TEMPLATE_TYPES,
} from "@/modules/work-items/item-rules";

import { createEmptyTestDatabase, siblingTestDatabase } from "../../helpers/test-database";

/**
 * Phase 5's migrations over Phase 4 data (Phase 5 Tests, D2): existing organizations get the item
 * types and priorities, and existing projects their template's types.
 */
const urls = siblingTestDatabase("upgrade");
const PHASE_4_MIGRATIONS = 5;
let client: postgres.Sql;
let folder: string;

/** The migrations folder as it stood at the end of Phase 4. */
function phase4Migrations(): string {
  const copy = mkdtempSync(join(tmpdir(), "auralith-migrations-"));
  cpSync("drizzle/migrations", copy, { recursive: true });
  const journalPath = join(copy, "meta", "_journal.json");
  const journal = JSON.parse(readFileSync(journalPath, "utf8"));
  journal.entries = journal.entries.slice(0, PHASE_4_MIGRATIONS);
  writeFileSync(journalPath, JSON.stringify(journal));
  return copy;
}

beforeAll(async () => {
  await createEmptyTestDatabase(urls.ownerUrl);
  client = postgres(urls.ownerUrl, { max: 1, onnotice: () => {} });
  folder = phase4Migrations();
  await migrate(drizzle(client), { migrationsFolder: folder });
});

afterAll(async () => {
  await client?.end();
  if (folder) rmSync(folder, { recursive: true, force: true });
});

it("adds item types, priorities and template types to Phase 4 data", async () => {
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

  await migrate(drizzle(client), { migrationsFolder: "drizzle/migrations" });

  const types = await client`
    select name, icon, level, built_in from item_types where organization_id = ${organization.id}`;
  expect(types.map((type) => type.built_in).sort()).toEqual(
    BUILT_IN_TYPES.map((type) => type.builtIn).sort(),
  );
  for (const type of BUILT_IN_TYPES) {
    expect(types).toContainEqual({
      name: type.name,
      icon: type.icon,
      level: type.level,
      built_in: type.builtIn,
    });
  }
  const priorities = await client`
    select name from priorities where organization_id = ${organization.id} order by rank`;
  expect(priorities.map((priority) => priority.name)).toEqual([...DEFAULT_PRIORITIES]);

  for (const template of templates) {
    const enabled = await client`
      select t.built_in from project_item_types p join item_types t on t.id = p.item_type_id
      where p.project_id = ${projects[template]}`;
    expect(enabled.map((row) => row.built_in).sort()).toEqual([...TEMPLATE_TYPES[template]].sort());
  }
  const [counter] = await client`select item_counter from projects where id = ${projects.scrum}`;
  expect(counter.item_counter).toBe(0);
});
