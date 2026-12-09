import { eq } from "drizzle-orm";

import { loadLocalEnv, switchToTestDatabase } from "../../src/config/tooling-env";
import { closeDatabase, getDatabase } from "../../src/db";
import { organizationRoleAssignments, organizations, projects, sbuMemberships, sbus, users } from "../../src/db/schema";
import { hashPassword } from "../../src/modules/auth/password-hash";
import { ensureOrganization } from "../../src/modules/organization/ensure-organization";
import { actorFor } from "./accounts";
import { createTestItem } from "./items";
import { createProjectRow, grantRole } from "./projects";

/**
 * Accounts and work for the moving, cloning, archive and trash browser test (Phase 18), made
 * directly in the test database: an SBU admin (Ada) who administers two projects in two SBUs, a
 * member (Ben) of the first SBU only, and an organization admin (Olu) who belongs to no SBU and so
 * has no access to either project. In the first project, a task assigned to Ben with two subtasks,
 * made through the real commands. Prints the two project keys. Test database only.
 */
async function main() {
  const [adminEmail, memberEmail, orgAdminEmail, password] = process.argv.slice(2);
  loadLocalEnv();
  switchToTestDatabase();
  const database = getDatabase();
  await ensureOrganization(database);
  const [organization] = await database.select({ id: organizations.id }).from(organizations);
  const organizationId = organization.id;
  await database.update(organizations).set({ requireTwoStep: false });
  const passwordHash = await hashPassword(password);
  const make = async (email: string, name: string) =>
    (await database.insert(users).values({ organizationId, email, name, status: "active", passwordHash }).returning())[0];
  const ada = await make(adminEmail, "Ada Achebe");
  const ben = await make(memberEmail, "Ben Bauer");
  const olu = await make(orgAdminEmail, "Olu Okafor");
  await database.insert(organizationRoleAssignments).values({ organizationId, userId: olu.id, role: "admin" });

  const makeSbu = async (name: string) =>
    (await database.insert(sbus).values({ organizationId, name }).returning())[0];
  const harbour = await makeSbu("Harbour");
  const dockyard = await makeSbu("Dockyard");
  await database.insert(sbuMemberships).values([
    { organizationId, sbuId: harbour.id, userId: ada.id, role: "admin" },
    { organizationId, sbuId: harbour.id, userId: ben.id, role: "member" },
    { organizationId, sbuId: dockyard.id, userId: ada.id, role: "admin" },
  ]);

  const first = await createProjectRow(harbour.id, ada);
  const second = await createProjectRow(dockyard.id, ada);
  await database.update(projects).set({ key: "LIFA", name: "Harbour work" }).where(eq(projects.id, first.id));
  await database.update(projects).set({ key: "LIFB", name: "Dockyard work" }).where(eq(projects.id, second.id));
  for (const project of [first, second]) await grantRole(project.id, { type: "user", id: ada.id }, "administrator");
  await grantRole(first.id, { type: "sbu", id: harbour.id }, "member");

  const adaActor = await actorFor(ada);
  const parent = await createTestItem(adaActor, first.id, { summary: "Mend the net", assigneeUserId: ben.id });
  for (const summary of ["Cut the twine", "Knot the corners"]) {
    await createTestItem(adaActor, first.id, { summary, parentId: parent.itemId });
  }
  console.log(JSON.stringify({ first: "LIFA", second: "LIFB", item: parent.key }));
  await closeDatabase();
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Unknown error");
  process.exit(1);
});
