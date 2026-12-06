import { eq } from "drizzle-orm";

import { loadLocalEnv, switchToTestDatabase } from "../../src/config/tooling-env";
import { closeDatabase, getDatabase } from "../../src/db";
import { organizations, projectRoleGrants, projectRolePermissions, projects, users } from "../../src/db/schema";
import { hashPassword } from "../../src/modules/auth/password-hash";

/**
 * Adds a person who is a Viewer of a project, and lets the project's Viewers comment, for the
 * comments browser test (Phase 12). Test database only.
 */
async function main() {
  const [email, name, password, projectKey] = process.argv.slice(2);
  loadLocalEnv();
  switchToTestDatabase();
  const database = getDatabase();
  const [organization] = await database.select({ id: organizations.id }).from(organizations);
  const [project] = await database.select({ id: projects.id }).from(projects).where(eq(projects.key, projectKey));
  const [user] = await database
    .insert(users)
    .values({ organizationId: organization.id, email, name, status: "active", passwordHash: await hashPassword(password) })
    .returning({ id: users.id });
  await database
    .insert(projectRoleGrants)
    .values({ organizationId: organization.id, projectId: project.id, role: "viewer", userId: user.id });
  await database
    .insert(projectRolePermissions)
    .values({ projectId: project.id, role: "viewer", permission: "items.comment" });
  console.log(JSON.stringify({ userId: user.id }));
  await closeDatabase();
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Unknown error");
  process.exit(1);
});
