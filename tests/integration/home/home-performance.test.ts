import { and, eq, inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, expect, it } from "vitest";

import type { Database } from "@/db";
import * as schema from "@/db/schema";
import {
  itemTypes,
  priorities,
  projectItemTypes,
  projectRoleGrants,
  projectRolePermissions,
  projects,
  sbuMemberships,
  sbus,
  users,
} from "@/db/schema";
import { withTransaction } from "@/infrastructure/transactions/with-transaction";
import { createSession, resolveSession } from "@/modules/auth/sessions";
import { applyStarterBoard } from "@/modules/boards/boards";
import { getHome } from "@/modules/home/home";
import { ensureOrganization } from "@/modules/organization/ensure-organization";
import { getProfile } from "@/modules/organization/profiles";
import type { Actor } from "@/modules/permissions/authorize";
import { ADJUSTABLE_ROLES, ROLE_DEFAULTS } from "@/modules/permissions/project-permissions";
import { TEMPLATE_TYPES } from "@/modules/work-items/item-rules";
import { applyStarterWorkflow } from "@/modules/workflows/workflows";

import { prepareTestDatabase, siblingTestDatabase } from "../../helpers/test-database";

/**
 * Phase 17 D22: for a person in 12 projects of a 5,000-item organization, Home within 1.5 seconds
 * and a profile's recent work within 1 second. One item in a hundred is restricted. In its own
 * database, so the shared one stays small. The full load test is Phase 21.
 */
const urls = siblingTestDatabase("home17");
const PROJECTS = 12;
const PER_PROJECT = 417;
const HOME_MS = 1_500;
const PROFILE_MS = 1_000;

let owner: postgres.Sql;
let runtime: postgres.Sql;
let database: Database;
let reader: Actor;
let readerId: string;
let leadActor: Actor;

async function actorOf(person: { id: string; organizationId: string }): Promise<Actor> {
  const token = await withTransaction(database, (tx) => createSession(tx, person));
  const live = await resolveSession(database, token);
  if (!live) throw new Error("No session");
  return { ...live, requestId: "00000000-0000-4000-8000-000000000001" };
}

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
  readerId = person.id;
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

  for (let index = 0; index < PROJECTS; index += 1) {
    const key = `H${String.fromCharCode(65 + index)}`;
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
    const [{ id: todo }] = await owner`
      select s.id from workflow_statuses s join workflows w on w.id = s.workflow_id
      where w.project_id = ${project.id} and s.category = 'todo' and s.removed_at is null order by s.position limit 1`;
    // Every third item is the reader's, every fifth reported by them, every seventh watched by them.
    await owner`
      insert into work_items (organization_id, project_id, number, item_type_id, summary, priority_id, reporter_user_id,
        assignee_user_id, status_id, rank, created_at, updated_at)
      select ${organizationId}, ${project.id}, n, ${task.id}, 'Item ' || n, ${priority.id},
        case when n % 5 = 0 then ${person.id}::uuid else ${lead.id}::uuid end,
        case when n % 3 = 0 then ${person.id}::uuid else null end,
        ${todo}::uuid, 'm' || lpad(n::text, 8, '0'), now() - make_interval(mins => n), now() - make_interval(mins => n)
      from generate_series(1, ${PER_PROJECT}) n`;
    await owner`
      insert into item_watches (organization_id, user_id, item_id, state)
      select organization_id, ${person.id}, id, 'watching' from work_items where project_id = ${project.id} and number % 7 = 0`;
    await owner`
      insert into work_item_restrictions (item_id, organization_id, set_by_user_id)
      select id, organization_id, ${lead.id} from work_items where project_id = ${project.id} and number % 100 = 1`;
    await owner`
      insert into work_item_restriction_members (organization_id, item_id, user_id)
      select organization_id, item_id, ${lead.id} from work_item_restrictions r
      where not exists (select 1 from work_item_restriction_members m where m.item_id = r.item_id)`;
  }
  await owner`
    insert into recent_views (organization_id, user_id, kind, target_id, viewed_at)
    select organization_id, ${person.id}, 'item', id, now() - make_interval(mins => number)
    from work_items where number between 1 and 4 limit 40`;
  await owner`analyze`;
  reader = await actorOf(person);
  leadActor = await actorOf(lead);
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
  expect(items).toBe(PROJECTS * PER_PROJECT);
});

it("builds Home within 1.5 seconds and a profile within 1 second, without counting hidden items", async () => {
  const home = await timed(() => getHome(database, reader));
  // Restricted items (number 1, 101, 201, 301, 401) are the lead's alone: 401 and 301 and 101 are
  // not the reader's, so only those that are theirs by assignment are left out of the total.
  const [{ visible }] = await owner`
    select count(*)::int as visible from work_items w
    where w.assignee_user_id = ${readerId}
      and not exists (select 1 from work_item_restrictions r where r.item_id = w.id)`;
  expect(home.result.assigned.total).toBe(visible);
  expect(home.result.assigned.rows.length).toBe(10);
  expect(home.result.projects).toHaveLength(8);
  expect(home.result.recent.length).toBeGreaterThan(0);

  const profile = await timed(() => getProfile(database, leadActor, readerId));
  console.info(`Phase 17 timings: Home ${Math.round(home.ms)} ms, profile ${Math.round(profile.ms)} ms`);
  expect(home.ms).toBeLessThan(HOME_MS);
  expect(profile.ms).toBeLessThan(PROFILE_MS);
});
