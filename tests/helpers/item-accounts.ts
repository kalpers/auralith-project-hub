import { loadLocalEnv, switchToTestDatabase } from "../../src/config/tooling-env";
import { closeDatabase, getDatabase } from "../../src/db";
import {
  organizationRoleAssignments,
  organizations,
  projectRoleGrants,
  projectRolePermissions,
  projects,
  sbuMemberships,
  sbus,
  users,
} from "../../src/db/schema";
import { hashPassword } from "../../src/modules/auth/password-hash";
import { applyStarterBoard } from "../../src/modules/boards/boards";
import { ensureOrganization } from "../../src/modules/organization/ensure-organization";
import { ROLE_DEFAULTS } from "../../src/modules/permissions/project-permissions";
import { applyTemplateTypes } from "../../src/modules/work-items/item-types";
import { applyStarterWorkflow } from "../../src/modules/workflows/workflows";

/**
 * Accounts for the work items, workflows and boards browser tests (Phases 5 to 7), made directly in
 * the test database: an SBU admin and two members of an SBU whose members are members of a Scrum
 * (or, when asked, Kanban) project. With "org-admin" last, the SBU admin is also an organization
 * admin (Phase 10). Prints the project's key and the SBU's ID. Test database only.
 */
async function main() {
  const [adminEmail, firstEmail, secondEmail, password, projectKey = "WORK", sbuName = "Item Desk", kind, extra] =
    process.argv.slice(2);
  const template = kind === "kanban" ? "kanban" : "scrum";
  loadLocalEnv();
  switchToTestDatabase();
  const database = getDatabase();
  await ensureOrganization(database);
  const [organization] = await database.select({ id: organizations.id }).from(organizations);
  const organizationId = organization.id;
  await database.update(organizations).set({ requireTwoStep: false });
  const passwordHash = await hashPassword(password);
  const make = async (email: string, name: string) => {
    const [user] = await database
      .insert(users)
      .values({ organizationId, email, name, status: "active", passwordHash })
      .returning({ id: users.id });
    return user.id;
  };
  const adminId = await make(adminEmail, "Ada Achebe");
  if (extra === "org-admin") {
    await database.insert(organizationRoleAssignments).values({ organizationId, userId: adminId, role: "admin" });
  }
  const firstId = await make(firstEmail, "Ben Bauer");
  const secondId = await make(secondEmail, "Cara Castillo");
  const [sbu] = await database
    .insert(sbus)
    .values({ organizationId, name: sbuName })
    .returning({ id: sbus.id });
  await database.insert(sbuMemberships).values([
    { organizationId, sbuId: sbu.id, userId: adminId, role: "admin" },
    { organizationId, sbuId: sbu.id, userId: firstId, role: "member" },
    { organizationId, sbuId: sbu.id, userId: secondId, role: "member" },
  ]);
  const [project] = await database
    .insert(projects)
    .values({
      organizationId,
      sbuId: sbu.id,
      key: projectKey,
      name: "Field work",
      leadUserId: adminId,
      color: "teal",
      template,
    })
    .returning({ id: projects.id, key: projects.key });
  await database
    .insert(projectRoleGrants)
    .values({ organizationId, projectId: project.id, role: "member", sbuId: sbu.id });
  await database.insert(projectRolePermissions).values(
    ROLE_DEFAULTS.member.map((permission) => ({
      projectId: project.id,
      role: "member" as const,
      permission,
    })),
  );
  await database.transaction(async (tx) => {
    await applyTemplateTypes(tx, { id: project.id, organizationId, template });
    await applyStarterWorkflow(tx, { id: project.id, organizationId, template });
    await applyStarterBoard(tx, { id: project.id, organizationId, template });
  });
  console.log(JSON.stringify({ projectKey: project.key, sbuId: sbu.id }));
  await closeDatabase();
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Unknown error");
  process.exit(1);
});
