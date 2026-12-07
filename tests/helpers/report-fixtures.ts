import { randomUUID } from "node:crypto";

import { and, eq, sql } from "drizzle-orm";

import { loadLocalEnv, switchToTestDatabase } from "../../src/config/tooling-env";
import { closeDatabase, getDatabase } from "../../src/db";
import { groupMemberships, groups, projects, users, workflowStatuses, workflows, workItems } from "../../src/db/schema";
import { saveFilter } from "../../src/modules/filters/saved-filters";
import type { Actor } from "../../src/modules/permissions/authorize";
import { createSprint, startSprint } from "../../src/modules/sprints/sprints";
import { createItem, updateItemField } from "../../src/modules/work-items/work-items";
import { completeSprint } from "../../src/workflows/complete-sprint";
import { moveCard } from "../../src/workflows/move-card";
import { planItems } from "../../src/workflows/plan-items";
import { actorFor } from "./accounts";
import { builtInTypeId, priorityId } from "./projects";
import { sprintVersion } from "./sprints";

/**
 * Work for the reports and dashboards browser test (Phase 16), in a Scrum project made by
 * `item-accounts.ts`, through the real commands so history is as the app writes it:
 *
 * - "setup": four tasks and a bug restricted to the admin and the first member, with estimates;
 *   Sprint 1 (two tasks, one finished) completed; Sprint 2 (the rest and the bug) running. A group
 *   of the admin and the second member, and a private filter of the admin's.
 * - "finish KEY": moves an item to Done, as on the board.
 *
 * Test database only.
 */
async function main() {
  const [mode, projectKey, adminEmail, firstEmail, secondEmail] = process.argv.slice(2);
  loadLocalEnv();
  switchToTestDatabase();
  const database = getDatabase();
  const [project] = await database.select().from(projects).where(eq(projects.key, projectKey));
  const person = async (email: string) => (await database.select().from(users).where(eq(users.email, email)))[0];
  const admin = await person(adminEmail);
  const first = await person(firstEmail);
  const actor = async (user: typeof admin) => actorFor(user);
  const doneStatus = async () =>
    (
      await database
        .select({ id: workflowStatuses.id })
        .from(workflowStatuses)
        .innerJoin(workflows, eq(workflows.id, workflowStatuses.workflowId))
        .where(and(eq(workflows.projectId, project.id), eq(workflowStatuses.category, "done"), sql`${workflowStatuses.removedAt} is null`))
        .limit(1)
    )[0].id;
  const finish = async (by: Actor, itemId: string) => {
    const [row] = await database.select({ statusId: workItems.statusId }).from(workItems).where(eq(workItems.id, itemId));
    await moveCard(database, by, {
      itemId,
      shownStatusId: row.statusId,
      toStatusId: await doneStatus(),
      position: null,
      requestKey: randomUUID(),
    });
  };

  if (mode === "finish") {
    const number = Number(process.argv[7]);
    const [item] = await database
      .select({ id: workItems.id })
      .from(workItems)
      .where(and(eq(workItems.projectId, project.id), eq(workItems.number, number)));
    await finish(await actor(first), item.id);
    await closeDatabase();
    return;
  }

  const lead = await actor(admin);
  const member = await actor(first);
  const make = async (summary: string, estimate: string, options: { bug?: boolean; restricted?: boolean } = {}) => {
    const { itemId } = await createItem(database, member, {
      projectId: project.id,
      itemTypeId: await builtInTypeId(options.bug ? "bug" : "task"),
      summary,
      description: null,
      priorityId: await priorityId(),
      assigneeUserId: null,
      labels: [],
      dueDate: null,
      parentId: null,
      restriction: options.restricted ? { userIds: [admin.id, first.id], groupIds: [] } : null,
      requestKey: randomUUID(),
    });
    await updateItemField(database, member, { itemId, field: "estimate", shown: null, value: estimate });
    return itemId;
  };
  const reef = await make("Chart the reef", "3");
  const buoys = await make("Paint the buoys", "2");
  const tides = await make("Log the tides", "5");
  const lamp = await make("Fix the harbour lamp", "1");
  const bug = await make("Restricted harbour bug", "8", { bug: true, restricted: true });

  const run = async (name: string, itemIds: string[], days: number) => {
    const { sprintId } = await createSprint(database, lead, { projectId: project.id, name });
    await planItems(database, member, { itemIds, sprintId, position: null, requestKey: randomUUID() });
    const start = new Date().toISOString().slice(0, 10);
    const end = new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    await startSprint(database, lead, {
      sprintId,
      expectedVersion: await sprintVersion(sprintId),
      details: { name, goal: "", startDate: start, endDate: end },
      requestKey: randomUUID(),
    });
    return sprintId;
  };
  const sprint1 = await run("Sprint 1", [reef, buoys], 7);
  await finish(member, reef);
  await completeSprint(database, lead, {
    sprintId: sprint1,
    expectedVersion: await sprintVersion(sprint1),
    destination: { kind: "backlog" },
    requestKey: randomUUID(),
  });
  await run("Sprint 2", [buoys, tides, lamp, bug], 14);

  const second = await person(secondEmail);
  const [group] = await database
    .insert(groups)
    .values({ organizationId: project.organizationId, sbuId: null, name: "Harbour readers" })
    .returning({ id: groups.id });
  await database.insert(groupMemberships).values([
    { organizationId: project.organizationId, groupId: group.id, userId: admin.id },
    { organizationId: project.organizationId, groupId: group.id, userId: second.id },
  ]);
  await saveFilter(database, lead, { name: "Ada's private list", query: `project = ${project.key}`, columns: [] });
  await closeDatabase();
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Unknown error");
  process.exit(1);
});
