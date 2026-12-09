import { eq } from "drizzle-orm";

import { loadLocalEnv, switchToTestDatabase } from "../../src/config/tooling-env";
import { closeDatabase, getDatabase } from "../../src/db";
import { projects, users } from "../../src/db/schema";
import { actorFor } from "./accounts";
import { createTestItem } from "./items";

/**
 * Work for the Home and profiles browser test (Phase 17), in a project made by `item-accounts.ts`,
 * through the real commands: a task of the admin's assigned to the first member, and a bug restricted
 * to the admin alone and assigned to them. Test database only.
 */
async function main() {
  const [projectKey, adminEmail, firstEmail] = process.argv.slice(2);
  loadLocalEnv();
  switchToTestDatabase();
  const database = getDatabase();
  const [project] = await database.select().from(projects).where(eq(projects.key, projectKey));
  const person = async (email: string) => (await database.select().from(users).where(eq(users.email, email)))[0];
  const admin = await person(adminEmail);
  const first = await person(firstEmail);
  const adminActor = await actorFor(admin);
  await createTestItem(adminActor, project.id, { summary: "Mend the net", assigneeUserId: first.id });
  await createTestItem(adminActor, project.id, {
    summary: "Restricted harbour bug",
    assigneeUserId: admin.id,
    restriction: { userIds: [admin.id], groupIds: [] },
  });
  await closeDatabase();
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Unknown error");
  process.exit(1);
});
