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
 * Accounts and work for the CSV export and import browser test (Phase 19), made directly in the
 * test database: an SBU admin (Ada) who administers the project, a member (Ben) who may import,
 * and an organization admin (Olu) who belongs to no SBU and so has no access to it. Two ordinary
 * items and one that only Ada may view, made through the real commands. Test database only.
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

  const [harbour] = await database.insert(sbus).values({ organizationId, name: "Quayside" }).returning();
  await database.insert(sbuMemberships).values([
    { organizationId, sbuId: harbour.id, userId: ada.id, role: "admin" },
    { organizationId, sbuId: harbour.id, userId: ben.id, role: "member" },
  ]);
  const project = await createProjectRow(harbour.id, ada);
  await database.update(projects).set({ key: "IMPA", name: "Harbour imports" }).where(eq(projects.id, project.id));
  await grantRole(project.id, { type: "user", id: ada.id }, "administrator");
  await grantRole(project.id, { type: "sbu", id: harbour.id }, "member");

  const adaActor = await actorFor(ada);
  await createTestItem(adaActor, project.id, { summary: "Mend the net" });
  await createTestItem(adaActor, project.id, { summary: "=SUM(1+1) in a title" });
  await createTestItem(adaActor, project.id, {
    summary: "Private chart notes",
    restriction: { userIds: [ada.id], groupIds: [] },
  });
  console.log(JSON.stringify({ project: "IMPA" }));
  await closeDatabase();
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Unknown error");
  process.exit(1);
});
