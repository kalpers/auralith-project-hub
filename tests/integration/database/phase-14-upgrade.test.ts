import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { afterAll, beforeAll, expect, it } from "vitest";

import * as schema from "@/db/schema";
import { jobKinds } from "@/infrastructure/jobs/job-kinds";
import { runJobs } from "@/infrastructure/jobs/run-jobs";
import { SEARCH_REINDEX_JOB } from "@/modules/search/entries";

import { createEmptyTestDatabase, siblingTestDatabase } from "../../helpers/test-database";

/**
 * Phase 14's migrations over Phase 13 data: items and comments stay as they were, each organization
 * gets one queued search reindex job (D13), and that job builds entries for existing items and
 * comments, leaving out deleted comments. The new tables' checks hold.
 */
const urls = siblingTestDatabase("upgrade14");
const PHASE_4_MIGRATIONS = 5;
const PHASE_13_MIGRATIONS = 23;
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

it("keeps Phase 13 data, queues one reindex per organization that indexes existing text, and enforces the new tables' rules", async () => {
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
  await migrate(drizzle(client), { migrationsFolder: migrationsUpTo(PHASE_13_MIGRATIONS) });

  const [task] = await client`select id from item_types where built_in = 'task'`;
  const [priority] = await client`select id from priorities where name = 'Medium'`;
  const doc = (text: string) => JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
  const item = async (number: number, summary: string, description: string | null) =>
    (
      await client`
        insert into work_items (organization_id, project_id, number, item_type_id, summary, description, description_schema, priority_id, reporter_user_id, status_id, rank)
        select ${organization.id}, ${project.id}, ${number}, ${task.id}, ${summary}, ${description === null ? null : doc(description)}::jsonb,
          ${description === null ? null : 2}, ${priority.id}, ${lead.id}, s.id, ${`m${number}`}
        from workflow_statuses s join workflows w on w.id = s.workflow_id
        where w.project_id = ${project.id} and s.is_initial
        returning id`
    )[0].id as string;
  const first = await item(1, "Printer jams", "Paper tray broken");
  const second = await item(2, "Second", null);
  await client`insert into work_item_labels (item_id, label) values (${second}, 'hardware')`;
  const [kept] = await client`
    insert into item_comments (organization_id, project_id, item_id, author_user_id, body, body_schema)
    values (${organization.id}, ${project.id}, ${second}, ${lead.id}, ${doc("A walrus appeared")}::jsonb, 2) returning id`;
  await client`
    insert into item_comments (organization_id, project_id, item_id, author_user_id, body, body_schema, deleted_at, deleted_by_user_id)
    values (${organization.id}, ${project.id}, ${first}, ${lead.id}, null, null, now(), ${lead.id})`;
  const before = {
    items: await client`select id, number, rank, version, updated_at, description from work_items order by number`,
    comments: await client`select id, body, deleted_at from item_comments order by id`,
  };

  await migrate(drizzle(client), { migrationsFolder: "drizzle/migrations" });

  expect(await client`select id, number, rank, version, updated_at, description from work_items order by number`).toEqual(before.items);
  expect(await client`select id, body, deleted_at from item_comments order by id`).toEqual(before.comments);
  expect(await client`select search_language from organizations`).toEqual([{ search_language: "english" }]);
  expect(await client`select organization_id, kind, status from background_jobs`).toEqual([
    { organization_id: organization.id, kind: SEARCH_REINDEX_JOB, status: "queued" },
  ]);
  for (const table of ["item_search_entries", "saved_filters", "saved_filter_shares", "project_quick_filters", "bulk_edit_items"]) {
    const [{ rows }] = await client`select count(*)::int as rows from ${client(table)}`;
    expect(rows).toBe(0);
  }

  // The job indexes existing items and comments that aren't deleted.
  await runJobs(drizzle(client, { schema }), jobKinds, { kinds: [SEARCH_REINDEX_JOB], maxMilliseconds: 60_000, maxBatches: 100 });
  expect(await client`select status from background_jobs`).toEqual([{ status: "succeeded" }]);
  const entries = await client`select item_id, comment_id from item_search_entries order by item_id, comment_id nulls first`;
  const order = (rows: { item_id: string; comment_id: string | null }[]) =>
    [...rows].sort((a, b) => `${a.item_id}${a.comment_id ?? ""}`.localeCompare(`${b.item_id}${b.comment_id ?? ""}`));
  expect(order(entries as never)).toEqual(
    order([
      { item_id: first, comment_id: null },
      { item_id: second, comment_id: null },
      { item_id: second, comment_id: kept.id },
    ]),
  );
  const found = async (words: string) =>
    (await client`select distinct item_id from item_search_entries where vector @@ plainto_tsquery('english', ${words})`).map((row) => row.item_id);
  expect(await found("jamming")).toEqual([first]);
  expect(await found("tray")).toEqual([first]);
  expect(await found("hardware")).toEqual([second]);
  expect(await found("walrus")).toEqual([second]);

  // Running it again changes nothing.
  await client`insert into background_jobs (organization_id, kind, input) values (${organization.id}, ${SEARCH_REINDEX_JOB}, '{}'::jsonb)`;
  await runJobs(drizzle(client, { schema }), jobKinds, { kinds: [SEARCH_REINDEX_JOB], maxMilliseconds: 60_000, maxBatches: 100 });
  expect(order((await client`select item_id, comment_id from item_search_entries`) as never)).toEqual(order(entries as never));

  // The new tables' rules.
  await expect(client`update organizations set search_language = 'klingon'`).rejects.toThrow(/organizations_search_language_check/);
  const filter = (name: string) => client`
    insert into saved_filters (organization_id, owner_user_id, name, query)
    values (${organization.id}, ${lead.id}, ${name}, '') returning id`;
  const [saved] = await filter("Mine");
  await expect(filter("MINE")).rejects.toThrow(/saved_filters_name_unique/);
  await expect(filter("   ")).rejects.toThrow(/saved_filters_name_check/);
  await expect(client`
    insert into saved_filter_shares (organization_id, filter_id, sbu_id, project_id)
    values (${organization.id}, ${saved.id}, ${sbu.id}, ${project.id})`).rejects.toThrow(/saved_filter_shares_target_check/);
  await expect(client`
    insert into project_quick_filters (project_id, filter_id, position)
    values (${project.id}, ${saved.id}, 6)`).rejects.toThrow(/project_quick_filters_position_check/);
  const [job] = await client`select id from background_jobs limit 1`;
  await expect(client`
    insert into bulk_edit_items (job_id, organization_id, item_id, position, outcome)
    values (${job.id}, ${organization.id}, ${first}, 0, 'skipped')`).rejects.toThrow(/bulk_edit_items_reason_check/);
});
