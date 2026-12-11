import { and, eq } from "drizzle-orm";

import { loadLocalEnv, switchToTestDatabase } from "../../src/config/tooling-env";
import { closeDatabase, getDatabase } from "../../src/db";
import {
  itemTypes,
  priorities,
  projects,
  users,
  workItemRestrictionMembers,
  workItemRestrictions,
  workItems,
} from "../../src/db/schema";
import { initialStatusId } from "../../src/modules/workflows/workflows";

/**
 * Items for the GitHub browser test (Phase 23), added to a project made by `item-accounts.ts`: item 1
 * that everyone in the project sees, and item 2 restricted to the first member. Test database only.
 */
async function main() {
  const [projectKey, firstEmail] = process.argv.slice(2);
  loadLocalEnv();
  switchToTestDatabase();
  const database = getDatabase();
  const [project] = await database.select().from(projects).where(eq(projects.key, projectKey));
  const organizationId = project.organizationId;
  const [first] = await database.select({ id: users.id }).from(users).where(eq(users.email, firstEmail));
  const [task] = await database
    .select({ id: itemTypes.id })
    .from(itemTypes)
    .where(and(eq(itemTypes.organizationId, organizationId), eq(itemTypes.builtIn, "task")));
  const [medium] = await database
    .select({ id: priorities.id })
    .from(priorities)
    .where(and(eq(priorities.organizationId, organizationId), eq(priorities.name, "Medium")));
  const statusId = await initialStatusId(database as never, project.id);
  const item = (number: number, summary: string) => ({
    organizationId,
    projectId: project.id,
    number,
    itemTypeId: task.id,
    summary,
    priorityId: medium.id,
    reporterUserId: project.leadUserId,
    statusId,
    rank: `m${String(number).padStart(6, "0")}`,
  });
  await database.insert(workItems).values(item(1, "Sign in page"));
  const [hidden] = await database.insert(workItems).values(item(2, "Private release notes")).returning({ id: workItems.id });
  await database.insert(workItemRestrictions).values({ organizationId, itemId: hidden.id, setByUserId: project.leadUserId });
  await database.insert(workItemRestrictionMembers).values({ organizationId, itemId: hidden.id, userId: first.id });
  await database.update(projects).set({ itemCounter: 2 }).where(eq(projects.id, project.id));
  await closeDatabase();
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Unknown error");
  process.exit(1);
});
