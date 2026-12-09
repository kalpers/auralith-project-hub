import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { afterAll, beforeAll, expect, it } from "vitest";

import { createEmptyTestDatabase, siblingTestDatabase } from "../../helpers/test-database";

/**
 * Phase 17's migration over Phase 16 data: people, items, dashboards and comments stay as they were,
 * every person starts with no title or photo, the recent views table starts empty, and the new
 * rules hold (D5, D13, D14, D18, D23).
 */
const urls = siblingTestDatabase("upgrade17");
const PHASE_4_MIGRATIONS = 5;
const PHASE_16_MIGRATIONS = 27;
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

it("keeps Phase 16 data, gives nobody a title or photo, starts recent views empty, and enforces the rules", async () => {
  const [organization] = await client`
    insert into organizations (name) values ('Upgrade') returning id`;
  const [lead] = await client`
    insert into users (organization_id, email, name, status, password_hash)
    values (${organization.id}, 'lead@example.test', 'Lead', 'active', 'x') returning id`;
  const [other] = await client`
    insert into users (organization_id, email, name, status, password_hash)
    values (${organization.id}, 'other@example.test', 'Other', 'active', 'x') returning id`;
  await migrate(drizzle(client), { migrationsFolder: migrationsUpTo(PHASE_16_MIGRATIONS) });
  await client`insert into dashboards (organization_id, owner_user_id, name) values (${organization.id}, ${lead.id}, 'Kept')`;
  const before = {
    users: await client`select id, email, name, status, appearance, version, created_at from users order by email`,
    dashboards: await client`select id, name, layout, created_at from dashboards order by id`,
  };

  await migrate(drizzle(client), { migrationsFolder: "drizzle/migrations" });

  expect(await client`select id, email, name, status, appearance, version, created_at from users order by email`).toEqual(before.users);
  expect(await client`select id, name, layout, created_at from dashboards order by id`).toEqual(before.dashboards);
  const people = await client`select title, photo_object_id, photo_kind, photo_changed_at from users`;
  expect(people).toHaveLength(2);
  expect(people.every((row) => row.title === null && row.photo_object_id === null && row.photo_kind === null && row.photo_changed_at === null)).toBe(true);
  const [{ views }] = await client`select count(*)::int as views from recent_views`;
  expect(views).toBe(0);

  // Titles: 1 to 100 characters, or none.
  await client`update users set title = ${"é".repeat(100)} where id = ${lead.id}`;
  await expect(client`update users set title = ${"x".repeat(101)} where id = ${lead.id}`).rejects.toThrow(/users_title_check/);
  await expect(client`update users set title = '' where id = ${lead.id}`).rejects.toThrow(/users_title_check/);

  // Photos: all three columns or none, only PNG, JPEG or WebP, and a real stored object.
  const [object] = await client`
    insert into stored_objects (organization_id, uploaded_by_user_id, size, kind, checksum)
    values (${organization.id}, ${other.id}, 5, 'image/png', ${"0".repeat(64)}) returning id`;
  await expect(client`update users set photo_object_id = ${object.id} where id = ${other.id}`).rejects.toThrow(/users_photo_check/);
  await expect(
    client`update users set photo_object_id = ${object.id}, photo_kind = 'image/svg+xml', photo_changed_at = now() where id = ${other.id}`,
  ).rejects.toThrow(/users_photo_check/);
  await expect(
    client`update users set photo_object_id = gen_random_uuid(), photo_kind = 'image/png', photo_changed_at = now() where id = ${other.id}`,
  ).rejects.toThrow(/users_photo_object_id_stored_objects_id_fk/);
  await client`update users set photo_object_id = ${object.id}, photo_kind = 'image/png', photo_changed_at = now() where id = ${other.id}`;
  // A stored object a photo uses can't be removed under it.
  await expect(client`delete from stored_objects where id = ${object.id}`).rejects.toThrow(/users_photo_object_id_stored_objects_id_fk/);

  // Recent views: one row per person and target, known kinds only.
  const target = "11111111-1111-4111-8111-111111111111";
  const view = (kind: string) => client`
    insert into recent_views (organization_id, user_id, kind, target_id) values (${organization.id}, ${lead.id}, ${kind}, ${target})`;
  await view("item");
  await expect(view("item")).rejects.toThrow(/recent_views_unique/);
  await view("project");
  await expect(view("board")).rejects.toThrow(/recent_views_kind_check/);
});
