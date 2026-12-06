import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { afterAll, beforeAll, expect, it } from "vitest";

import { createEmptyTestDatabase, siblingTestDatabase } from "../../helpers/test-database";

/**
 * Phase 12's migrations over Phase 11 data: items, history and attachments stay as they were, no
 * item has a remaining time or its own original estimate, the new tables are empty, their checks
 * hold, and work logs can't be changed (D22).
 */
const urls = siblingTestDatabase("upgrade12");
const PHASE_4_MIGRATIONS = 5;
const PHASE_11_MIGRATIONS = 19;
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

it("keeps Phase 11 items as they were and enforces the comment and work log tables' rules", async () => {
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
  await migrate(drizzle(client), { migrationsFolder: migrationsUpTo(PHASE_11_MIGRATIONS) });

  const [task] = await client`select id from item_types where built_in = 'task'`;
  const [priority] = await client`select id from priorities where name = 'Medium'`;
  const [item] = await client`
    insert into work_items (organization_id, project_id, number, item_type_id, summary, priority_id, reporter_user_id, status_id, rank, estimate)
    select ${organization.id}, ${project.id}, 1, ${task.id}, 'Item 1', ${priority.id}, ${lead.id}, s.id, 'm1', 3
    from workflow_statuses s join workflows w on w.id = s.workflow_id
    where w.project_id = ${project.id} and s.is_initial
    returning id`;
  await client`
    insert into work_item_history (organization_id, project_id, item_id, change_id, actor_user_id, field)
    values (${organization.id}, ${project.id}, ${item.id}, gen_random_uuid(), ${lead.id}, 'created')`;
  const [stored] = await client`
    insert into stored_objects (organization_id, uploaded_by_user_id, size, kind, checksum)
    values (${organization.id}, ${lead.id}, 4, 'text/plain', 'c') returning id`;
  await client`
    insert into item_attachments (organization_id, item_id, stored_object_id, name, uploaded_by_user_id)
    values (${organization.id}, ${item.id}, ${stored.id}, 'a.txt', ${lead.id})`;
  const before = {
    items: await client`select id, number, rank, estimate, version, updated_at from work_items`,
    history: await client`select id, field from work_item_history order by id`,
    attachments: await client`select id, item_id, name from item_attachments`,
  };

  await migrate(drizzle(client), { migrationsFolder: "drizzle/migrations" });

  expect(await client`select id, number, rank, estimate, version, updated_at from work_items`).toEqual(before.items);
  expect(await client`select id, field from work_item_history order by id`).toEqual(before.history);
  expect(await client`select id, item_id, name from item_attachments`).toEqual(before.attachments);
  expect(await client`select remaining_minutes, original_estimate_minutes from work_items`).toEqual([
    { remaining_minutes: null, original_estimate_minutes: null },
  ]);
  for (const table of ["item_comments", "comment_reactions", "item_work_logs"]) {
    const [{ rows }] = await client`select count(*)::int as rows from ${client(table)}`;
    expect(rows).toBe(0);
  }

  // Times on the item: 0 to 999 hours, or none.
  for (const wrong of [-1, 59941]) {
    await expect(client`update work_items set remaining_minutes = ${wrong}`).rejects.toThrow(/work_items_time_check/);
    await expect(client`update work_items set original_estimate_minutes = ${wrong}`).rejects.toThrow(
      /work_items_time_check/,
    );
  }
  await client`update work_items set remaining_minutes = 0, original_estimate_minutes = 59940`;

  // Comments: a body while not deleted, none once deleted, with who deleted it; no thread of its own.
  const body = JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Hi" }] }] });
  const [top] = await client`
    insert into item_comments (organization_id, project_id, item_id, author_user_id, body, body_schema)
    values (${organization.id}, ${project.id}, ${item.id}, ${lead.id}, ${body}::jsonb, 2) returning id`;
  await client`
    insert into item_comments (organization_id, project_id, item_id, thread_id, author_user_id, body, body_schema)
    values (${organization.id}, ${project.id}, ${item.id}, ${top.id}, ${lead.id}, ${body}::jsonb, 2)`;
  await expect(client`
    insert into item_comments (organization_id, project_id, item_id, author_user_id, body, body_schema)
    values (${organization.id}, ${project.id}, ${item.id}, ${lead.id}, null, null)`).rejects.toThrow(
    /item_comments_deleted_check/,
  );
  await expect(client`
    insert into item_comments (organization_id, project_id, item_id, author_user_id, body, body_schema)
    values (${organization.id}, ${project.id}, ${item.id}, ${lead.id}, ${body}::jsonb, null)`).rejects.toThrow(
    /item_comments_deleted_check/,
  );
  await expect(client`update item_comments set body = null, body_schema = null, deleted_at = now() where id = ${top.id}`).rejects.toThrow(
    /item_comments_deleted_check/,
  );
  await client`update item_comments set body = null, body_schema = null, deleted_at = now(), deleted_by_user_id = ${lead.id} where id = ${top.id}`;
  await expect(client`update item_comments set thread_id = id where id = ${top.id}`).rejects.toThrow(
    /item_comments_thread_check/,
  );

  // Reactions: once per person and emoji, 1 to 32 characters.
  const [reply] = await client`select id from item_comments where thread_id is not null`;
  const react = (emoji: string) => client`
    insert into comment_reactions (organization_id, comment_id, user_id, emoji)
    values (${organization.id}, ${reply.id}, ${lead.id}, ${emoji})`;
  await react("👍");
  await expect(react("👍")).rejects.toThrow(/comment_reactions_unique/);
  await expect(react("")).rejects.toThrow(/comment_reactions_emoji_check/);

  // Work logs: the shape of each kind, minutes and notes in range, each log replaced once.
  const workLog = (values: { kind?: string; replaces?: string | null; minutes?: number | null; day?: string | null; note?: string }) =>
    client`
      insert into item_work_logs (organization_id, project_id, item_id, kind, replaces_log_id, user_id, created_by_user_id, work_date, minutes, note)
      values (${organization.id}, ${project.id}, ${item.id}, ${values.kind ?? "log"}, ${values.replaces ?? null}, ${lead.id}, ${lead.id},
        ${values.day === undefined ? "2026-12-01" : values.day}::date, ${values.minutes === undefined ? 30 : values.minutes}, ${values.note ?? ""})
      returning id`;
  const [first] = await workLog({});
  await workLog({ kind: "correction", replaces: first.id, minutes: 20 });
  await expect(workLog({ kind: "removal", replaces: first.id, minutes: null, day: null })).rejects.toThrow(
    /item_work_logs_replaces_unique/,
  );
  await expect(workLog({ kind: "correction" })).rejects.toThrow(/item_work_logs_shape_check/);
  await expect(workLog({ minutes: null, day: null })).rejects.toThrow(/item_work_logs_shape_check/);
  await expect(workLog({ minutes: 0 })).rejects.toThrow(/item_work_logs_minutes_check/);
  await expect(workLog({ minutes: 59941 })).rejects.toThrow(/item_work_logs_minutes_check/);
  await expect(workLog({ note: "x".repeat(1001) })).rejects.toThrow(/item_work_logs_note_check/);
  const [second] = await workLog({});
  await expect(workLog({ kind: "removal", replaces: second.id, minutes: null, day: null, note: "why" })).rejects.toThrow(
    /item_work_logs_shape_check/,
  );
  await workLog({ kind: "removal", replaces: second.id, minutes: null, day: null });

  // Append-only, even for the owner.
  await expect(client`update item_work_logs set minutes = 1`).rejects.toThrow(/append-only/);
  await expect(client`delete from item_work_logs`).rejects.toThrow(/append-only/);

  // History accepts the new fields.
  for (const field of ["time-remaining", "original-estimate"]) {
    await client`
      insert into work_item_history (organization_id, project_id, item_id, change_id, actor_user_id, field, to_value)
      values (${organization.id}, ${project.id}, ${item.id}, gen_random_uuid(), ${lead.id}, ${field}, '60'::jsonb)`;
  }
});
