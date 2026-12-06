import { sql } from "drizzle-orm";
import { beforeAll, expect, it } from "vitest";

import { getDatabase } from "@/db";
import type { Actor } from "@/modules/permissions/authorize";
import { createVersion, getVersion, listVersions } from "@/modules/releases/releases";
import { searchItems } from "@/modules/search/item-search";

import { actorFor, createUser } from "../../helpers/accounts";
import { getTestOrganizationId } from "../../helpers/organization";
import { builtInTypeId, createProjectRow, createSbuRow, grantRole, priorityId } from "../../helpers/projects";

/**
 * Phase 15's performance check: a version with 5,000 items, one in a hundred restricted, opens,
 * lists and filters within 1 second for a member of the project.
 */
const ITEMS = 5_000;
const LIMIT_MS = 1_000;
const db = () => getDatabase();

let reader: Actor;
let projectKey: string;
let versionId: string;
let versionName: string;

beforeAll(async () => {
  const lead = await createUser();
  const member = await createUser();
  const leadActor = await actorFor(lead);
  reader = await actorFor(member);
  const sbuId = (await createSbuRow([member], [lead])).id;
  const project = await createProjectRow(sbuId, lead);
  projectKey = project.key;
  await grantRole(project.id, { type: "user", id: lead.id }, "administrator");
  await grantRole(project.id, { type: "sbu", id: sbuId }, "member");
  versionName = `Perf ${project.key}`;
  versionId = (
    await createVersion(db(), leadActor, {
      projectId: project.id,
      details: { name: versionName, description: "", startDate: null, releaseDate: null },
    })
  ).versionId;

  const organizationId = await getTestOrganizationId();
  const task = await builtInTypeId("task");
  const priority = await priorityId();
  // Statuses in turn, so the version has items in every category.
  await db().execute(sql`
    insert into work_items (organization_id, project_id, number, item_type_id, summary, priority_id, reporter_user_id, status_id, rank)
    select ${organizationId}, ${project.id}, n, ${task}, 'Item ' || n, ${priority}, ${lead.id},
      (select array_agg(s.id order by s.position) from workflow_statuses s join workflows w on w.id = s.workflow_id
        where w.project_id = ${project.id} and s.removed_at is null)[1 + n % 3],
      'm' || lpad(n::text, 8, '0')
    from generate_series(1, ${ITEMS}) n`);
  await db().execute(sql`
    insert into work_item_versions (item_id, version_id, kind)
    select id, ${versionId}, 'fix' from work_items where project_id = ${project.id}`);
  await db().execute(sql`
    insert into work_item_restrictions (item_id, organization_id, set_by_user_id)
    select id, organization_id, ${lead.id} from work_items where project_id = ${project.id} and number % 100 = 1`);
  await db().execute(sql`
    insert into work_item_restriction_members (organization_id, item_id, user_id)
    select r.organization_id, r.item_id, ${lead.id} from work_item_restrictions r
    join work_items w on w.id = r.item_id where w.project_id = ${project.id}`);
  await db().execute(sql`analyze`);
}, 120_000);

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

it("opens, lists and filters a version of 5,000 items within a second", async () => {
  const visible = ITEMS - ITEMS / 100;
  const opened = await timed(() => getVersion(db(), reader, { projectKey, versionId, page: 50 }));
  expect(opened.result.progress.total).toBe(visible);
  expect(opened.result.items).toHaveLength(50);
  const listed = await timed(() => listVersions(db(), reader, { projectKey }));
  expect(listed.result.versions[0].progress.total).toBe(visible);
  const filtered = await timed(() => searchItems(db(), reader, { text: `fix version = "${versionName}" order by key` }));
  expect(filtered.result.outcome === "ok" && filtered.result.total).toBe(visible);

  const released = await timed(() => searchItems(db(), reader, { text: `fix version = unreleased and fix version is not empty order by key` }));
  expect(released.result.outcome === "ok" && released.result.total).toBeGreaterThanOrEqual(visible);
  const results = { "open a version": opened.ms, "list versions": listed.ms, "filter by version": filtered.ms, "filter by state": released.ms };
  console.info("Phase 15 version timings (ms):", Object.fromEntries(Object.entries(results).map(([k, v]) => [k, Math.round(v)])));
  for (const ms of Object.values(results)) expect(ms).toBeLessThan(LIMIT_MS);
});
