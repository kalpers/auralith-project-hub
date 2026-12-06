import { and, eq, inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, expect, it } from "vitest";

import type { Database } from "@/db";
import * as schema from "@/db/schema";
import { itemTypes, priorities, projectItemTypes, projectRoleGrants, projectRolePermissions, projects, sbuMemberships, sbus, users } from "@/db/schema";
import { withTransaction } from "@/infrastructure/transactions/with-transaction";
import { createSession, resolveSession } from "@/modules/auth/sessions";
import { applyStarterBoard } from "@/modules/boards/boards";
import { ensureOrganization } from "@/modules/organization/ensure-organization";
import type { Actor } from "@/modules/permissions/authorize";
import { ADJUSTABLE_ROLES, ROLE_DEFAULTS } from "@/modules/permissions/project-permissions";
import { quickFind, searchItems, type SearchResult } from "@/modules/search/item-search";
import { TEMPLATE_TYPES } from "@/modules/work-items/item-rules";
import { applyStarterWorkflow } from "@/modules/workflows/workflows";

import { prepareTestDatabase, siblingTestDatabase } from "../../helpers/test-database";

/**
 * Phase 14 D34: with 100,000 items and 50,000 comments, a typical filter, a text search, a count and
 * quick find each answer within 1 second for a person who can browse 15 of 20 projects, some items
 * restricted. In its own database, so the shared one stays small. The full load test is Phase 21.
 */
const urls = siblingTestDatabase("search14");
const PROJECTS = 20;
const VISIBLE_PROJECTS = 15;
const ITEMS_PER_PROJECT = 5_000;
const LIMIT_MS = 1_000;
const WORDS = ["login", "printer", "report", "payment", "search", "export", "upload", "billing"];
const AREAS = ["mobile", "desktop", "server", "network", "storage", "kiosk", "portal"];

let owner: postgres.Sql;
let runtime: postgres.Sql;
let database: Database;
let reader: Actor;

beforeAll(async () => {
  await prepareTestDatabase(urls);
  owner = postgres(urls.ownerUrl, { max: 1, onnotice: () => {} });
  runtime = postgres(urls.runtimeUrl, { max: 4, onnotice: () => {} });
  database = drizzle(runtime, { schema });
  await ensureOrganization(database);
  const [organization] = await database.select({ id: schema.organizations.id }).from(schema.organizations);
  const organizationId = organization.id;

  const [lead, person] = await database
    .insert(users)
    .values([
      { organizationId, email: "lead@example.test", name: "Lead", status: "active", passwordHash: "x" },
      { organizationId, email: "reader@example.test", name: "Reader", status: "active", passwordHash: "x" },
    ])
    .returning();
  const [sbu] = await database.insert(sbus).values({ organizationId, name: "Unit" }).returning();
  await database.insert(sbuMemberships).values({ organizationId, sbuId: sbu.id, userId: person.id, role: "member" });
  const [task] = await database
    .select({ id: itemTypes.id })
    .from(itemTypes)
    .where(and(eq(itemTypes.organizationId, organizationId), eq(itemTypes.builtIn, "task")));
  const priorityIds = (await database.select({ id: priorities.id }).from(priorities)).map((row) => row.id);
  const types = await database
    .select({ id: itemTypes.id })
    .from(itemTypes)
    .where(and(eq(itemTypes.organizationId, organizationId), inArray(itemTypes.builtIn, [...TEMPLATE_TYPES.scrum])));

  for (let index = 0; index < PROJECTS; index += 1) {
    const key = `P${String.fromCharCode(65 + index)}`;
    const [project] = await database
      .insert(projects)
      .values({ organizationId, sbuId: sbu.id, key, name: `Project ${key}`, leadUserId: lead.id, color: "teal", template: "scrum" })
      .returning();
    await database
      .insert(projectRolePermissions)
      .values(ADJUSTABLE_ROLES.flatMap((role) => ROLE_DEFAULTS[role].map((permission) => ({ projectId: project.id, role, permission }))));
    await database.insert(projectItemTypes).values(types.map((type) => ({ projectId: project.id, itemTypeId: type.id })));
    await withTransaction(database, async (tx) => {
      await applyStarterWorkflow(tx, project);
      await applyStarterBoard(tx, project);
    });
    await database.insert(projectRoleGrants).values({ organizationId, projectId: project.id, role: "administrator", userId: lead.id });
    if (index < VISIBLE_PROJECTS) {
      await database.insert(projectRoleGrants).values({ organizationId, projectId: project.id, role: "member", sbuId: sbu.id });
    }
    const statuses = (
      await owner`
        select s.id from workflow_statuses s join workflows w on w.id = s.workflow_id
        where w.project_id = ${project.id} and s.category <> 'done' and s.removed_at is null order by s.position`
    ).map((row) => row.id as string);
    await owner`
      insert into work_items (organization_id, project_id, number, item_type_id, summary, priority_id, reporter_user_id,
        assignee_user_id, status_id, rank, created_at, updated_at)
      select ${organizationId}, ${project.id}, n, ${task.id},
        'Item ' || n || ' ' || (string_to_array(${WORDS.join(",")}, ','))[1 + n % 8] || ' ' || (string_to_array(${AREAS.join(",")}, ','))[1 + (n / 8) % 7],
        (string_to_array(${priorityIds.join(",")}, ',')::uuid[])[1 + n % ${priorityIds.length}],
        ${lead.id}, case when n % 3 = 0 then ${person.id}::uuid end,
        (string_to_array(${statuses.join(",")}, ',')::uuid[])[1 + n % ${statuses.length}],
        'm' || lpad(n::text, 8, '0'), now() - make_interval(mins => n), now() - make_interval(mins => n)
      from generate_series(1, ${ITEMS_PER_PROJECT}) n`;
  }

  // Labels on one item in ten, restrictions on one in a hundred (lead only), comments on every other.
  await owner`insert into work_item_labels (item_id, label) select id, 'triage' from work_items where number % 10 = 0`;
  await owner`
    insert into work_item_restrictions (item_id, organization_id, set_by_user_id)
    select id, organization_id, ${lead.id} from work_items where number % 100 = 1`;
  await owner`
    insert into work_item_restriction_members (organization_id, item_id, user_id)
    select organization_id, item_id, ${lead.id} from work_item_restrictions`;
  await owner`
    insert into item_comments (organization_id, project_id, item_id, author_user_id, body, body_schema)
    select organization_id, project_id, id, ${lead.id},
      jsonb_build_object('type', 'doc', 'content', jsonb_build_array(jsonb_build_object('type', 'paragraph',
        'content', jsonb_build_array(jsonb_build_object('type', 'text', 'text', 'Seen again on ' || summary))))), 2
    from work_items where number % 2 = 0`;
  // Search entries as the reindex job writes them (D10), in one statement for speed.
  await owner`
    insert into item_search_entries (organization_id, project_id, item_id, title, labels, body, vector)
    select w.organization_id, w.project_id, w.id, w.summary, p.key || '-' || w.number, '',
      setweight(to_tsvector('english', w.summary), 'A') || setweight(to_tsvector('english', p.key || '-' || w.number), 'B')
    from work_items w join projects p on p.id = w.project_id`;
  await owner`
    insert into item_search_entries (organization_id, project_id, item_id, comment_id, body, vector)
    select organization_id, project_id, item_id, id, body->'content'->0->'content'->0->>'text',
      setweight(to_tsvector('english', body->'content'->0->'content'->0->>'text'), 'C')
    from item_comments`;
  await owner`analyze`;

  const token = await withTransaction(database, (tx) => createSession(tx, person));
  const live = await resolveSession(database, token);
  if (!live) throw new Error("No session");
  reader = { ...live, requestId: "00000000-0000-4000-8000-000000000001" };
}, 600_000);

afterAll(async () => {
  await runtime?.end();
  await owner?.end();
});

/** The middle of three timed runs, after one to warm up. */
async function timed<T>(run: () => Promise<T>): Promise<{ ms: number; result: T }> {
  let result = await run();
  const times: number[] = [];
  for (let i = 0; i < 3; i += 1) {
    const start = performance.now();
    result = await run();
    times.push(performance.now() - start);
  }
  return { ms: times.sort((a, b) => a - b)[1], result };
}

it("has the data the plan names", async () => {
  const [{ items }] = await owner`select count(*)::int as items from work_items`;
  const [{ comments }] = await owner`select count(*)::int as comments from item_comments`;
  expect(items).toBe(PROJECTS * ITEMS_PER_PROJECT);
  expect(comments).toBe((PROJECTS * ITEMS_PER_PROJECT) / 2);
});

it("answers a typical filter, a text search, a count and quick find within a second", async () => {
  const visible = VISIBLE_PROJECTS * (ITEMS_PER_PROJECT - ITEMS_PER_PROJECT / 100);
  const cases: Record<string, () => Promise<unknown>> = {
    "typical filter": () => searchItems(database, reader, { text: "assignee = me and status category != done order by updated desc" }),
    "text search": () => searchItems(database, reader, { text: 'text ~ "printer" and label = triage' }),
    "count of everything": () => searchItems(database, reader, { text: "order by priority desc, key" }),
    "quick find": () => quickFind(database, reader, "printer mob"),
  };
  const results: Record<string, number> = {};
  for (const [name, run] of Object.entries(cases)) {
    const { ms, result } = await timed(run);
    results[name] = Math.round(ms);
    if (name !== "quick find") {
      const searched = result as SearchResult;
      expect(searched.outcome).toBe("ok");
      if (name === "count of everything" && searched.outcome === "ok") {
        expect(searched.capped).toBe(visible > 10_000);
      }
    }
  }
  console.info(`Phase 14 D34 timings (ms, median of 3): ${JSON.stringify(results)}`);
  for (const [name, ms] of Object.entries(results)) {
    expect(ms, name).toBeLessThan(LIMIT_MS);
  }
}, 120_000);
