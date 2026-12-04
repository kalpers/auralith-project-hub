import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { afterAll, beforeAll, expect, it } from "vitest";

import { createEmptyTestDatabase, siblingTestDatabase } from "../../helpers/test-database";

/**
 * Phase 11's migration over Phase 10 data: items, history and the organization stay as they were,
 * the upload limit starts at 100 MB, nothing has attachments, and the new tables' checks hold.
 */
const urls = siblingTestDatabase("upgrade11");
const PHASE_4_MIGRATIONS = 5;
const PHASE_10_MIGRATIONS = 18;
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

it("keeps Phase 10 items as they were and enforces the file tables' rules", async () => {
  const [organization] = await client`
    insert into organizations (name) values ('Upgrade') returning id`;
  const [lead] = await client`
    insert into users (organization_id, email, name, status)
    values (${organization.id}, 'lead@example.test', 'Lead', 'invited') returning id`;
  const [sbu] = await client`
    insert into sbus (organization_id, name) values (${organization.id}, 'Unit') returning id`;
  const [project] = await client`
    insert into projects (organization_id, sbu_id, key, name, lead_user_id, color, template)
    values (${organization.id}, ${sbu.id}, 'UPG', 'Kanban', ${lead.id}, 'teal', 'kanban')
    returning id`;
  await migrate(drizzle(client), { migrationsFolder: migrationsUpTo(PHASE_10_MIGRATIONS) });

  const [task] = await client`select id from item_types where built_in = 'task'`;
  const [priority] = await client`select id from priorities where name = 'Medium'`;
  const description = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Old" }] }] };
  const [item] = await client`
    insert into work_items (organization_id, project_id, number, item_type_id, summary, description, description_schema, priority_id, reporter_user_id, status_id, rank)
    select ${organization.id}, ${project.id}, 1, ${task.id}, 'Item 1', ${JSON.stringify(description)}::jsonb, 1, ${priority.id}, ${lead.id}, s.id, 'm1'
    from workflow_statuses s join workflows w on w.id = s.workflow_id
    where w.project_id = ${project.id} and s.is_initial
    returning id`;
  await client`
    insert into work_item_history (organization_id, project_id, item_id, change_id, actor_user_id, field)
    values (${organization.id}, ${project.id}, ${item.id}, gen_random_uuid(), ${lead.id}, 'created')`;
  const before = {
    items: await client`select id, number, rank, description, description_schema, version from work_items`,
    history: await client`select id, field from work_item_history order by id`,
    organization: await client`select id, name, require_two_step, version from organizations`,
  };

  await migrate(drizzle(client), { migrationsFolder: "drizzle/migrations" });

  expect(await client`select id, number, rank, description, description_schema, version from work_items`).toEqual(
    before.items,
  );
  expect(await client`select id, field from work_item_history order by id`).toEqual(before.history);
  expect(await client`select id, name, require_two_step, version from organizations`).toEqual(before.organization);
  for (const table of ["stored_objects", "item_attachments"]) {
    const [{ rows }] = await client`select count(*)::int as rows from ${client(table)}`;
    expect(rows).toBe(0);
  }

  // The upload limit: 100 MB to start, 1 to 500.
  expect((await client`select max_upload_megabytes from organizations`)[0].max_upload_megabytes).toBe(100);
  for (const wrong of [0, 501]) {
    await expect(client`update organizations set max_upload_megabytes = ${wrong}`).rejects.toThrow(
      /organizations_max_upload_check/,
    );
  }

  // Stored objects: what was found is all there or not yet, sizes aren't negative, keys are unique.
  const object = (values: { size?: number | null; kind?: string | null; checksum?: string | null; scan?: string; key?: string }) =>
    client`
      insert into stored_objects (organization_id, uploaded_by_user_id, size, kind, checksum, scan, key)
      values (${organization.id}, ${lead.id}, ${values.size ?? null}, ${values.kind ?? null}, ${values.checksum ?? null},
        ${values.scan ?? "none"}, coalesce(${values.key ?? null}::uuid, gen_random_uuid()))
      returning id, key`;
  const ready = { size: 4, kind: "text/plain", checksum: "c" };
  const [stored] = await client`
    insert into stored_objects (organization_id, uploaded_by_user_id, size, kind, checksum)
    values (${organization.id}, ${lead.id}, 4, 'text/plain', 'c') returning id, key`;
  await client`insert into stored_objects (organization_id, uploaded_by_user_id) values (${organization.id}, ${lead.id})`;
  await expect(object({ size: 4 })).rejects.toThrow(/stored_objects_complete_check/);
  await expect(object({ ...ready, size: -1 })).rejects.toThrow(/stored_objects_size_check/);
  await expect(object({ ...ready, scan: "infected" })).rejects.toThrow(/stored_objects_scan_check/);
  await expect(object({ ...ready, key: stored.key })).rejects.toThrow(/stored_objects_key_unique/);

  // Attachments: a name, removal recorded whole, only attached ones removed, and bytes let go of then.
  const attach = (values: { itemId?: string | null; objectId?: string | null; name?: string; removed?: boolean; removedBy?: boolean }) =>
    client`
      insert into item_attachments (organization_id, item_id, stored_object_id, name, uploaded_by_user_id, removed_at, removed_by_user_id)
      values (${organization.id}, ${values.itemId === undefined ? item.id : values.itemId}, ${values.objectId === undefined ? stored.id : values.objectId},
        ${values.name ?? "a.txt"}, ${lead.id}, ${values.removed ? "2026-12-01T00:00:00Z" : null}::timestamptz, ${(values.removedBy ?? values.removed) ? lead.id : null})`;
  await attach({});
  await attach({ itemId: null });
  await attach({ objectId: null, removed: true });
  await expect(attach({ name: "" })).rejects.toThrow(/item_attachments_name_check/);
  await expect(attach({ objectId: null, removed: true, removedBy: false })).rejects.toThrow(
    /item_attachments_removed_check/,
  );
  await expect(attach({ itemId: null, objectId: null, removed: true })).rejects.toThrow(/item_attachments_state_check/);
  await expect(attach({ removed: true })).rejects.toThrow(/item_attachments_state_check/);
  await expect(attach({ objectId: null })).rejects.toThrow(/item_attachments_state_check/);

  // History accepts attachment rows.
  await client`
    insert into work_item_history (organization_id, project_id, item_id, change_id, actor_user_id, field, to_value)
    values (${organization.id}, ${project.id}, ${item.id}, gen_random_uuid(), ${lead.id}, 'attachment', ${JSON.stringify(stored.id)}::jsonb)`;
});
