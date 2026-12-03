import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { afterAll, beforeAll, expect, it } from "vitest";

import { DEFAULT_HIDE_DONE_DAYS } from "@/modules/boards/board-rules";
import { compareRanks, fixedKey, isRankKey } from "@/modules/boards/rank";

import { createEmptyTestDatabase, siblingTestDatabase } from "../../helpers/test-database";

/**
 * Phase 7's migrations over Phase 6 data (D19): Scrum and Kanban projects get a board with a column
 * per live status, Basic projects none; items get ranks in number order and the time their status
 * last changed.
 */
const urls = siblingTestDatabase("upgrade7");
const PHASE_4_MIGRATIONS = 5;
const PHASE_6_MIGRATIONS = 11;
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

it("gives Phase 6 projects their board and items their rank and status time", async () => {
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
  await migrate(drizzle(client), { migrationsFolder: migrationsUpTo(PHASE_6_MIGRATIONS) });

  // The Kanban project removed Selected from its workflow.
  await client`
    update workflow_statuses set removed_at = now()
    where name = 'Selected' and workflow_id = (select id from workflows where project_id = ${projects.kanban})`;
  const [task] = await client`select id from item_types where built_in = 'task'`;
  const [priority] = await client`select id from priorities where name = 'Medium'`;
  const items: string[] = [];
  for (let number = 1; number <= 4; number += 1) {
    const [item] = await client`
      insert into work_items (organization_id, project_id, number, item_type_id, summary, priority_id, reporter_user_id, status_id, created_at)
      select ${organization.id}, ${projects.scrum}, ${number}, ${task.id}, ${`Item ${number}`}, ${priority.id}, ${lead.id}, s.id, '2026-11-01T00:00:00Z'
      from workflow_statuses s join workflows w on w.id = s.workflow_id
      where w.project_id = ${projects.scrum} and s.is_initial
      returning id`;
    items.push(item.id);
  }
  // Item 2 moved twice; item 3 was moved by a workflow change.
  for (const [item, field, at] of [
    [items[1], "status", "2026-11-10T00:00:00Z"],
    [items[1], "status", "2026-11-12T00:00:00Z"],
    [items[2], "status-moved", "2026-11-11T00:00:00Z"],
  ] as const) {
    await client`
      insert into work_item_history (organization_id, project_id, item_id, change_id, actor_user_id, field, occurred_at)
      values (${organization.id}, ${projects.scrum}, ${item}, gen_random_uuid(), ${lead.id}, ${field}, ${at})`;
  }

  await migrate(drizzle(client), { migrationsFolder: "drizzle/migrations" });

  const boards = await client`
    select b.id, p.template, b.kind, b.hide_done_after_days, b.version
    from boards b join projects p on p.id = b.project_id order by p.key`;
  expect(boards.map((b) => [b.template, b.kind, b.hide_done_after_days, b.version])).toEqual([
    ["scrum", "scrum", null, 1],
    ["kanban", "kanban", DEFAULT_HIDE_DONE_DAYS, 1],
  ]);
  for (const board of boards) {
    const columns = await client`
      select c.name, c.position, c.card_limit, array_agg(s.name) as statuses
      from board_columns c
      join board_column_statuses m on m.column_id = c.id and m.board_id = ${board.id}
      join workflow_statuses s on s.id = m.status_id
      where c.board_id = ${board.id}
      group by c.id order by c.position`;
    const names =
      board.template === "kanban"
        ? ["Backlog", "In progress", "In review", "Done"]
        : ["Backlog", "Selected", "In progress", "In review", "Done"];
    expect(columns.map((c) => [c.name, c.position, c.card_limit, c.statuses])).toEqual(
      names.map((name, position) => [name, position, null, [name]]),
    );
  }

  const ranked = await client`
    select number, rank, status_changed_at from work_items order by rank collate "C"`;
  expect(ranked.map((row) => row.number)).toEqual([1, 2, 3, 4]);
  const step = Math.floor(62 ** 5 / 5);
  expect(ranked.map((row) => row.rank)).toEqual([1, 2, 3, 4].map((n) => fixedKey(n * step, 5)));
  expect(ranked.every((row) => isRankKey(row.rank))).toBe(true);
  expect([...ranked.map((row) => row.rank)].sort(compareRanks)).toEqual(ranked.map((row) => row.rank));
  expect(ranked.map((row) => new Date(row.status_changed_at).toISOString())).toEqual([
    "2026-11-01T00:00:00.000Z",
    "2026-11-12T00:00:00.000Z",
    "2026-11-11T00:00:00.000Z",
    "2026-11-01T00:00:00.000Z",
  ]);
  const [nulls] = await client`select count(*)::int as n from work_items where rank is null`;
  expect(nulls.n).toBe(0);
});
