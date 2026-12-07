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
import { addGadget, createDashboard } from "@/modules/dashboards/dashboards";
import { viewDashboard } from "@/modules/dashboards/gadgets";
import { ensureOrganization } from "@/modules/organization/ensure-organization";
import type { Actor } from "@/modules/permissions/authorize";
import { ADJUSTABLE_ROLES, ROLE_DEFAULTS } from "@/modules/permissions/project-permissions";
import { localDay, addDays } from "@/modules/reports/report-rules";
import { getBurndown, getControlChart, getCreatedVsResolved, getCumulativeFlow } from "@/modules/reports/reports";
import { TEMPLATE_TYPES } from "@/modules/work-items/item-rules";
import { applyStarterWorkflow } from "@/modules/workflows/workflows";

import { prepareTestDatabase, siblingTestDatabase } from "../../helpers/test-database";

/**
 * Phase 16 D27: for a person in 12 projects, a 5,000-item project's 90-day cumulative flow, created
 * vs resolved and control chart each within 1.5 seconds, a 300-item sprint's burndown within 1 second,
 * and a 20-gadget dashboard within 3 seconds. Items have 120 days of status history, one in a hundred
 * restricted. In its own database, so the shared one stays small. The full load test is Phase 21.
 */
const urls = siblingTestDatabase("reports16");
const PROJECTS = 12;
const ITEMS = 5_000;
const SPRINT_ITEMS = 300;
const RANGE_MS = 1_500;
const BURNDOWN_MS = 1_000;
const DASHBOARD_MS = 3_000;

let owner: postgres.Sql;
let runtime: postgres.Sql;
let database: Database;
let reader: Actor;
let projectKey: string;
let projectId: string;
let sprintId: string;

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
  const [priority] = await database.select({ id: priorities.id }).from(priorities).limit(1);
  const types = await database
    .select({ id: itemTypes.id })
    .from(itemTypes)
    .where(and(eq(itemTypes.organizationId, organizationId), inArray(itemTypes.builtIn, [...TEMPLATE_TYPES.scrum])));

  const made: { id: string; key: string }[] = [];
  for (let index = 0; index < PROJECTS; index += 1) {
    const key = `R${String.fromCharCode(65 + index)}`;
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
    await database.insert(projectRoleGrants).values([
      { organizationId, projectId: project.id, role: "administrator", userId: lead.id },
      { organizationId, projectId: project.id, role: "member", sbuId: sbu.id },
    ]);
    made.push(project);
  }
  projectId = made[0].id;
  projectKey = made[0].key;

  const status = async (category: string) =>
    (
      await owner`
        select s.id from workflow_statuses s join workflows w on w.id = s.workflow_id
        where w.project_id = ${projectId} and s.category = ${category} and s.removed_at is null order by s.position limit 1`
    )[0].id as string;
  const [todo, doing, done] = [await status("todo"), await status("in_progress"), await status("done")];

  // 5,000 items over 120 days: half start a day after creation, a quarter finish two days later.
  await owner`
    insert into work_items (organization_id, project_id, number, item_type_id, summary, priority_id, reporter_user_id,
      status_id, rank, created_at, updated_at)
    select ${organizationId}, ${projectId}, n, ${task.id}, 'Item ' || n, ${priority.id}, ${lead.id},
      case when n % 4 = 0 then ${done}::uuid when n % 2 = 0 then ${doing}::uuid else ${todo}::uuid end,
      'm' || lpad(n::text, 8, '0'),
      now() - make_interval(days => 3 + n % 120, mins => n), now()
    from generate_series(1, ${ITEMS}) n`;
  await owner`
    insert into work_item_history (organization_id, project_id, item_id, actor_user_id, change_id, field, from_value, to_value, occurred_at)
    select organization_id, project_id, id, ${lead.id}, gen_random_uuid(), 'status', to_jsonb(${todo}::text), to_jsonb(${doing}::text),
      created_at + interval '1 day'
    from work_items where project_id = ${projectId} and number % 2 = 0`;
  await owner`
    insert into work_item_history (organization_id, project_id, item_id, actor_user_id, change_id, field, from_value, to_value, occurred_at)
    select organization_id, project_id, id, ${lead.id}, gen_random_uuid(), 'status', to_jsonb(${doing}::text), to_jsonb(${done}::text),
      created_at + interval '3 days'
    from work_items where project_id = ${projectId} and number % 4 = 0`;
  await owner`
    insert into work_item_restrictions (item_id, organization_id, set_by_user_id)
    select id, organization_id, ${lead.id} from work_items where number % 100 = 1`;
  await owner`
    insert into work_item_restriction_members (organization_id, item_id, user_id)
    select organization_id, item_id, ${lead.id} from work_item_restrictions`;

  // An active sprint of 300 items, started a week ago, each planned and estimated before the start.
  const today = localDay(Date.now(), "UTC");
  const [sprint] = await owner`
    insert into sprints (organization_id, project_id, name, state, start_date, end_date, started_at, position)
    values (${organizationId}, ${projectId}, 'Big sprint', 'active', ${addDays(today, -7)}, ${addDays(today, 7)},
      now() - interval '7 days', 0)
    returning id`;
  sprintId = sprint.id;
  await owner`
    update work_items set sprint_id = ${sprintId}, estimate = 1 + number % 5
    where project_id = ${projectId} and number <= ${SPRINT_ITEMS}`;
  await owner`
    insert into work_item_history (organization_id, project_id, item_id, actor_user_id, change_id, field, from_value, to_value, occurred_at)
    select organization_id, project_id, id, ${lead.id}, gen_random_uuid(), f.field, f.from_value, f.to_value, now() - interval '8 days'
    from work_items, lateral (values
      ('sprint', 'null'::jsonb, to_jsonb(${sprintId}::text)),
      ('estimate', 'null'::jsonb, to_jsonb(1 + number % 5))
    ) as f(field, from_value, to_value)
    where project_id = ${projectId} and number <= ${SPRINT_ITEMS}`;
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
  const [{ items }] = await owner`select count(*)::int as items from work_items where project_id = ${projectId}`;
  const [{ sprintItems }] = await owner`select count(*)::int as "sprintItems" from work_items where sprint_id = ${sprintId}`;
  expect(items).toBe(ITEMS);
  expect(sprintItems).toBe(SPRINT_ITEMS);
});

it("answers 90-day range reports within 1.5 seconds and a 300-item burndown within 1 second", async () => {
  const to = localDay(Date.now(), "UTC");
  const range = { projectKey, from: addDays(to, -89), to, typeIds: [] };
  const results: Record<string, number> = {};

  const flow = await timed(() => getCumulativeFlow(database, reader, range));
  results["cumulative flow"] = Math.round(flow.ms);
  expect(flow.result.points).toHaveLength(90);
  // Restricted items aren't counted.
  const total = Object.values(flow.result.points.at(-1)!.counts).reduce((sum, n) => sum + n, 0);
  expect(total).toBe(ITEMS - ITEMS / 100);

  const created = await timed(() => getCreatedVsResolved(database, reader, { ...range, cumulative: false }));
  results["created vs resolved"] = Math.round(created.ms);
  expect(created.result.rows.reduce((sum, row) => sum + row.created, 0)).toBeGreaterThan(3_000);

  const control = await timed(() => getControlChart(database, reader, range));
  results["control chart"] = Math.round(control.ms);
  expect(control.result.points.length).toBeGreaterThan(500);

  const burndown = await timed(() => getBurndown(database, reader, { projectKey, sprintId, unit: "estimate" }));
  results["burndown"] = Math.round(burndown.ms);
  expect(burndown.result.report?.start.scope).toBeGreaterThan(0);

  console.info(`Phase 16 D27 timings (ms, median of 3): ${JSON.stringify(results)}`);
  expect(results["cumulative flow"]).toBeLessThan(RANGE_MS);
  expect(results["created vs resolved"]).toBeLessThan(RANGE_MS);
  expect(results["control chart"]).toBeLessThan(RANGE_MS);
  expect(results["burndown"]).toBeLessThan(BURNDOWN_MS);
}, 120_000);

it("opens a 20-gadget dashboard within 3 seconds", async () => {
  const dashboardId = await createDashboard(database, reader, { name: "Busy", description: "", layout: 3 });
  const source = { kind: "project", projectId } as const;
  const gadgets: [string, unknown][] = [
    ["filter-results", { source, columns: ["key", "summary", "status"], rows: 20 }],
    ["count-by-field", { source, field: "status", chart: "pie" }],
    ["count-by-field", { source, field: "priority", chart: "bar" }],
    ["count-by-field", { source, field: "assignee", chart: "bar" }],
    ["assigned-to-me", {}],
    ["activity", { source: { kind: "projects", projectIds: [projectId] } }],
    ["sprint-burndown", { projectId, unit: "estimate" }],
    ["created-vs-resolved", { source, days: 90 }],
    ["created-vs-resolved", { source, days: 30 }],
    ["text-note", { text: "Welcome" }],
  ];
  for (let index = 0; index < 20; index += 1) {
    const [type, settings] = gadgets[index % gadgets.length];
    await addGadget(database, reader, { dashboardId, type, settings, expectedVersion: index + 1 });
  }
  const { ms, result } = await timed(() => viewDashboard(database, reader, dashboardId));
  console.info(`Phase 16 D27 dashboard timing (ms, median of 3): ${Math.round(ms)}`);
  expect(result.views).toHaveLength(20);
  expect(result.views.every((view) => view.state === "ok")).toBe(true);
  expect(ms).toBeLessThan(DASHBOARD_MS);
}, 120_000);
