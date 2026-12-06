import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { afterAll, beforeAll, expect, it } from "vitest";

import { createEmptyTestDatabase, siblingTestDatabase } from "../../helpers/test-database";

/**
 * Phase 13's migrations over Phase 12 data: items, comments and account notices stay as they were,
 * existing items get watches for their active reporters, assignees and comment authors (D5), the
 * organization's time zone is UTC (C2), and the new tables' checks hold.
 */
const urls = siblingTestDatabase("upgrade13");
const PHASE_4_MIGRATIONS = 5;
const PHASE_12_MIGRATIONS = 21;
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

it("keeps Phase 12 data, adds watches for existing items and enforces the new tables' rules", async () => {
  const [organization] = await client`
    insert into organizations (name) values ('Upgrade') returning id`;
  const person = async (name: string, status: string) =>
    (
      await client`
        insert into users (organization_id, email, name, status, password_hash)
        values (${organization.id}, ${`${name}@example.test`}, ${name}, ${status}, ${status === "active" ? "x" : null})
        returning id`
    )[0].id as string;
  const lead = await person("lead", "active");
  const assignee = await person("assignee", "active");
  const commenter = await person("commenter", "active");
  const gone = await person("gone", "deactivated");
  const [sbu] = await client`
    insert into sbus (organization_id, name) values (${organization.id}, 'Unit') returning id`;
  const [project] = await client`
    insert into projects (organization_id, sbu_id, key, name, lead_user_id, color, template)
    values (${organization.id}, ${sbu.id}, 'UPG', 'Scrum', ${lead}, 'teal', 'scrum')
    returning id`;
  await migrate(drizzle(client), { migrationsFolder: migrationsUpTo(PHASE_12_MIGRATIONS) });

  const [task] = await client`select id from item_types where built_in = 'task'`;
  const [priority] = await client`select id from priorities where name = 'Medium'`;
  const item = async (number: number, reporter: string, assigned: string | null) =>
    (
      await client`
        insert into work_items (organization_id, project_id, number, item_type_id, summary, priority_id, reporter_user_id, assignee_user_id, status_id, rank)
        select ${organization.id}, ${project.id}, ${number}, ${task.id}, ${`Item ${number}`}, ${priority.id}, ${reporter}, ${assigned}, s.id, ${`m${number}`}
        from workflow_statuses s join workflows w on w.id = s.workflow_id
        where w.project_id = ${project.id} and s.is_initial
        returning id`
    )[0].id as string;
  const first = await item(1, lead, assignee);
  const second = await item(2, gone, gone);
  const body = JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Hi" }] }] });
  for (const author of [commenter, commenter, gone]) {
    await client`
      insert into item_comments (organization_id, project_id, item_id, author_user_id, body, body_schema)
      values (${organization.id}, ${project.id}, ${second}, ${author}, ${body}::jsonb, 2)`;
  }
  await client`
    insert into account_notices (organization_id, user_id, kind)
    values (${organization.id}, ${lead}, 'item_access_requested'), (${organization.id}, ${lead}, 'password_reset')`;
  const before = {
    items: await client`select id, number, rank, version, updated_at from work_items order by number`,
    comments: await client`select id, body from item_comments order by id`,
    notices: await client`select id, kind, dismissed_at from account_notices order by id`,
  };

  await migrate(drizzle(client), { migrationsFolder: "drizzle/migrations" });

  expect(await client`select id, number, rank, version, updated_at from work_items order by number`).toEqual(before.items);
  expect(await client`select id, body from item_comments order by id`).toEqual(before.comments);
  expect(await client`select id, kind, dismissed_at from account_notices order by id`).toEqual(before.notices);
  expect(await client`select time_zone from organizations`).toEqual([{ time_zone: "UTC" }]);

  // Watches: active reporters, assignees and comment authors, once each; nobody inactive.
  const watches = await client`select user_id, item_id, state from item_watches order by item_id, user_id`;
  const expected = [
    { user_id: lead, item_id: first, state: "watching" },
    { user_id: assignee, item_id: first, state: "watching" },
    { user_id: commenter, item_id: second, state: "watching" },
  ];
  const order = (rows: { user_id: string; item_id: string }[]) =>
    [...rows].sort((a, b) => `${a.item_id}${a.user_id}`.localeCompare(`${b.item_id}${b.user_id}`));
  expect(order(watches as never)).toEqual(order(expected));
  for (const table of ["notifications", "notification_preferences", "item_due_reminders"]) {
    const [{ rows }] = await client`select count(*)::int as rows from ${client(table)}`;
    expect(rows).toBe(0);
  }

  // The organization's time zone: 1 to 64 characters.
  await expect(client`update organizations set time_zone = ''`).rejects.toThrow(/organizations_time_zone_check/);

  // Watches: once per person and item, watching or muted.
  await expect(client`
    insert into item_watches (organization_id, user_id, item_id, state)
    values (${organization.id}, ${lead}, ${first}, 'watching')`).rejects.toThrow(/item_watches_unique/);
  await expect(client`
    insert into item_watches (organization_id, user_id, item_id, state)
    values (${organization.id}, ${commenter}, ${first}, 'ignoring')`).rejects.toThrow(/item_watches_state_check/);

  // Notifications: a known kind, a target, an actor except for reminders, a comment for comments.
  const notice = (values: { kind: string; item?: string | null; actor?: string | null; source?: string | null; due?: string | null }) =>
    client`
      insert into notifications (organization_id, user_id, kind, project_id, item_id, actor_user_id, source_event_id, due_date)
      values (${organization.id}, ${lead}, ${values.kind}, ${project.id}, ${values.item === undefined ? first : values.item},
        ${values.actor === undefined ? assignee : values.actor}, ${values.source ?? null}, ${values.due ?? null}::date)`;
  await expect(notice({ kind: "liked" })).rejects.toThrow(/notifications_kind_check/);
  await expect(notice({ kind: "assigned", item: null })).rejects.toThrow(/notifications_target_check/);
  await expect(notice({ kind: "assigned", actor: null })).rejects.toThrow(/notifications_actor_check/);
  await expect(notice({ kind: "commented" })).rejects.toThrow(/notifications_comment_check/);
  await expect(notice({ kind: "due_soon", actor: null })).rejects.toThrow(/notifications_due_check/);
  await notice({ kind: "due_soon", actor: null, due: "2026-12-06" });
  await expect(notice({ kind: "due_soon", actor: null, due: "2026-12-06" })).rejects.toThrow(/unique/);
  const source = "00000000-0000-4000-8000-000000000001";
  await notice({ kind: "assigned", source });
  await expect(notice({ kind: "assigned", source })).rejects.toThrow(/notifications_source_unique/);

  // One reminder per item and due date.
  const remind = () => client`
    insert into item_due_reminders (organization_id, item_id, due_date)
    values (${organization.id}, ${first}, '2026-12-06')`;
  await remind();
  await expect(remind()).rejects.toThrow(/item_due_reminders_unique/);
});
