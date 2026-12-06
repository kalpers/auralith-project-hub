import { and, eq } from "drizzle-orm";

import { loadLocalEnv, switchToTestDatabase } from "../../src/config/tooling-env";
import { closeDatabase, getDatabase } from "../../src/db";
import {
  backgroundJobs,
  itemTypes,
  itemWatches,
  priorities,
  projectRoleGrants,
  projectRolePermissions,
  projects,
  users,
  workItemLabels,
  workItemRestrictionMembers,
  workItemRestrictions,
  workItems,
} from "../../src/db/schema";
import { jobKinds } from "../../src/infrastructure/jobs/job-kinds";
import { runJobs } from "../../src/infrastructure/jobs/run-jobs";
import { applyStarterBoard } from "../../src/modules/boards/boards";
import { ROLE_DEFAULTS } from "../../src/modules/permissions/project-permissions";
import { SEARCH_REINDEX_JOB } from "../../src/modules/search/entries";
import type { BuiltInType } from "../../src/modules/work-items/item-rules";
import { applyTemplateTypes } from "../../src/modules/work-items/item-types";
import { applyStarterWorkflow, initialStatusId } from "../../src/modules/workflows/workflows";

/**
 * Items for the search browser test (Phase 14), added to a project made by `item-accounts.ts`:
 * a story to find by its words, an item restricted to the first member, 120 items labelled
 * "batch", and a second project where the first member only views one more "batch" item, so a
 * bulk edit of every "batch" item skips one. The second member watches the first batch item. The
 * search index is then built, as after an upgrade. Test database only.
 */
async function main() {
  const [projectKey, otherKey, firstEmail, secondEmail] = process.argv.slice(2);
  loadLocalEnv();
  switchToTestDatabase();
  const database = getDatabase();
  const [project] = await database.select().from(projects).where(eq(projects.key, projectKey));
  const organizationId = project.organizationId;
  const person = async (email: string) => (await database.select({ id: users.id }).from(users).where(eq(users.email, email)))[0].id;
  const first = await person(firstEmail);
  const second = await person(secondEmail);
  const typeId = async (builtIn: BuiltInType) =>
    (
      await database
        .select({ id: itemTypes.id })
        .from(itemTypes)
        .where(and(eq(itemTypes.organizationId, organizationId), eq(itemTypes.builtIn, builtIn)))
    )[0].id;
  const [medium] = await database
    .select({ id: priorities.id })
    .from(priorities)
    .where(and(eq(priorities.organizationId, organizationId), eq(priorities.name, "Medium")));
  const statusId = await initialStatusId(database as never, project.id);
  const task = await typeId("task");
  const item = (projectId: string, status: string, number: number, values: Partial<typeof workItems.$inferInsert>) => ({
    organizationId,
    projectId,
    number,
    itemTypeId: task,
    summary: `Item ${number}`,
    priorityId: medium.id,
    reporterUserId: project.leadUserId,
    statusId: status,
    rank: `m${String(number).padStart(6, "0")}`,
    ...values,
  });

  const description = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Check it against the harbour chart." }] }] };
  await database.insert(workItems).values(
    item(project.id, statusId, 1, { itemTypeId: await typeId("story"), summary: "Calibrate the tide gauge", description, descriptionSchema: 1 }),
  );
  const [hidden] = await database
    .insert(workItems)
    .values(item(project.id, statusId, 2, { summary: "Private tide notes" }))
    .returning({ id: workItems.id });
  await database.insert(workItemRestrictions).values({ organizationId, itemId: hidden.id, setByUserId: project.leadUserId });
  await database.insert(workItemRestrictionMembers).values({ organizationId, itemId: hidden.id, userId: first });
  const batch = await database
    .insert(workItems)
    .values(Array.from({ length: 120 }, (_, i) => item(project.id, statusId, i + 3, { summary: `Batch item ${String(i + 1).padStart(3, "0")}` })))
    .returning({ id: workItems.id, number: workItems.number });
  await database.insert(workItemLabels).values(batch.map((row) => ({ itemId: row.id, label: "batch" })));
  await database.update(projects).set({ itemCounter: 122 }).where(eq(projects.id, project.id));
  const firstBatch = batch.find((row) => row.number === 3)!;
  await database.insert(itemWatches).values({ organizationId, userId: second, itemId: firstBatch.id, state: "watching" });

  // A second project in the same SBU, where the first member is only a viewer.
  const [other] = await database
    .insert(projects)
    .values({
      organizationId,
      sbuId: project.sbuId,
      key: otherKey,
      name: "Harbour office",
      leadUserId: project.leadUserId,
      color: "plum",
      template: "scrum",
      itemCounter: 1,
    })
    .returning();
  await database.insert(projectRoleGrants).values({ organizationId, projectId: other.id, role: "viewer", userId: first });
  // Viewers browse only, by default; any extra viewer permissions are kept as for a new project.
  if (ROLE_DEFAULTS.viewer.length > 0) {
    await database
      .insert(projectRolePermissions)
      .values(ROLE_DEFAULTS.viewer.map((permission) => ({ projectId: other.id, role: "viewer" as const, permission })));
  }
  const otherStatus = await database.transaction(async (tx) => {
    await applyTemplateTypes(tx, { id: other.id, organizationId, template: "scrum" });
    await applyStarterWorkflow(tx, { id: other.id, organizationId, template: "scrum" });
    await applyStarterBoard(tx, { id: other.id, organizationId, template: "scrum" });
    return initialStatusId(tx, other.id);
  });
  const [elsewhere] = await database
    .insert(workItems)
    .values(item(other.id, otherStatus, 1, { summary: "Batch item elsewhere" }))
    .returning({ id: workItems.id });
  await database.insert(workItemLabels).values({ itemId: elsewhere.id, label: "batch" });

  // Index what was added directly, as the upgrade's job does (D13).
  await database.insert(backgroundJobs).values({ organizationId, kind: SEARCH_REINDEX_JOB, input: {} });
  await runJobs(database, jobKinds, { kinds: [SEARCH_REINDEX_JOB], limit: 20, maxMilliseconds: 60_000, maxBatches: 1_000 });
  console.log(JSON.stringify({ projectKey, otherKey }));
  await closeDatabase();
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Unknown error");
  process.exit(1);
});
