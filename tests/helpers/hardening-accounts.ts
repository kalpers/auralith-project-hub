import { eq } from "drizzle-orm";

import { loadLocalEnv, switchToTestDatabase } from "../../src/config/tooling-env";
import { closeDatabase, getDatabase } from "../../src/db";
import { organizationRoleAssignments, organizations, projects, sbuMemberships, sbus, users } from "../../src/db/schema";
import { hashPassword } from "../../src/modules/auth/password-hash";
import { setItemRestriction } from "../../src/modules/work-items/restrictions";
import { ensureOrganization } from "../../src/modules/organization/ensure-organization";
import { actorFor } from "./accounts";
import { createTestItem } from "./items";
import { createProjectRow, grantRole } from "./projects";

/**
 * Accounts and work for the hardening browser test (Phase 20), made directly in the test database:
 * an organization admin (Olu) with no SBU and so no project access, an admin (Sam) of one SBU, an
 * admin (Tia) of another, and a member (Mo). Sam's project holds an item only Sam may view, made
 * through the real commands, so the audit log has an event about it. Test database only.
 */
async function main() {
  const [orgAdminEmail, samEmail, tiaEmail, memberEmail, password] = process.argv.slice(2);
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
  const olu = await make(orgAdminEmail, "Olu Okafor");
  const sam = await make(samEmail, "Sam Sandoval");
  const tia = await make(tiaEmail, "Tia Tanaka");
  const mo = await make(memberEmail, "Mo Mbeki");
  await database.insert(organizationRoleAssignments).values({ organizationId, userId: olu.id, role: "admin" });

  const [quayside] = await database.insert(sbus).values({ organizationId, name: "Quayside East" }).returning();
  const [hillside] = await database.insert(sbus).values({ organizationId, name: "Hillside East" }).returning();
  await database.insert(sbuMemberships).values([
    { organizationId, sbuId: quayside.id, userId: sam.id, role: "admin" },
    { organizationId, sbuId: quayside.id, userId: mo.id, role: "member" },
    { organizationId, sbuId: hillside.id, userId: tia.id, role: "admin" },
  ]);
  const project = await createProjectRow(quayside.id, sam);
  await database.update(projects).set({ key: "HARD", name: "Harbour hardening" }).where(eq(projects.id, project.id));
  await grantRole(project.id, { type: "user", id: sam.id }, "administrator");
  await grantRole(project.id, { type: "sbu", id: quayside.id }, "member");
  const samActor = await actorFor(sam);
  const hidden = await createTestItem(samActor, project.id, { summary: "Secret mooring plan" });
  await setItemRestriction(database, samActor, { itemId: hidden.itemId, members: { userIds: [sam.id], groupIds: [] } });
  console.log(JSON.stringify({ hiddenKey: hidden.key }));
  await closeDatabase();
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Unknown error");
  process.exit(1);
});
