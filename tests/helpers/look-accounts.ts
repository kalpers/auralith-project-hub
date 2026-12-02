import { loadLocalEnv, switchToTestDatabase } from "../../src/config/tooling-env";
import { closeDatabase, getDatabase } from "../../src/db";
import {
  groupMemberships,
  groups,
  organizationRoleAssignments,
  organizations,
  projectRoleGrants,
  projectRolePermissions,
  projects,
  sbuMemberships,
  sbus,
  users,
} from "../../src/db/schema";
import { ROLE_DEFAULTS } from "../../src/modules/permissions/project-permissions";
import { ensureOrganization } from "../../src/modules/organization/ensure-organization";
import { hashPassword } from "../../src/modules/auth/password-hash";

/**
 * Accounts for the look-and-feel browser test, made directly in the test database, so that file
 * doesn't depend on what other files did: the admin also runs an SBU with a group and a project
 * (Phase 4), so every screen has something to show. Prints their IDs. Test database only.
 */
async function main() {
  const [adminEmail, userEmail, password] = process.argv.slice(2);
  loadLocalEnv();
  switchToTestDatabase();
  const database = getDatabase();
  await ensureOrganization(database);
  const [organization] = await database.select({ id: organizations.id }).from(organizations);
  await database.update(organizations).set({ requireTwoStep: false });
  const passwordHash = await hashPassword(password);
  const make = async (email: string, name: string) => {
    const [user] = await database
      .insert(users)
      .values({ organizationId: organization.id, email, name, status: "active", passwordHash })
      .returning({ id: users.id });
    return user.id;
  };
  const adminId = await make(adminEmail, "Lena Lambert");
  const userId = await make(userEmail, "Pat Plain");
  await database
    .insert(organizationRoleAssignments)
    .values({ organizationId: organization.id, userId: adminId, role: "admin" });
  const organizationId = organization.id;
  const [sbu] = await database
    .insert(sbus)
    .values({ organizationId, name: "Field Research" })
    .returning({ id: sbus.id });
  await database.insert(sbuMemberships).values([
    { organizationId, sbuId: sbu.id, userId: adminId, role: "admin" },
    { organizationId, sbuId: sbu.id, userId, role: "member" },
  ]);
  const [group] = await database
    .insert(groups)
    .values({ organizationId, sbuId: sbu.id, name: "Reviewers" })
    .returning({ id: groups.id });
  await database.insert(groupMemberships).values({ organizationId, groupId: group.id, userId });
  await database.insert(groups).values({ organizationId, sbuId: null, name: "Support desk" });
  const [project] = await database
    .insert(projects)
    .values({
      organizationId,
      sbuId: sbu.id,
      key: "LOOK",
      name: "Survey tools",
      description: "Instruments and forms for field surveys.",
      leadUserId: adminId,
      color: "plum",
      template: "scrum",
    })
    .returning({ id: projects.id, key: projects.key });
  await database
    .insert(projectRoleGrants)
    .values({ organizationId, projectId: project.id, role: "member", sbuId: sbu.id });
  await database
    .insert(projectRolePermissions)
    .values(ROLE_DEFAULTS.member.map((permission) => ({ projectId: project.id, role: "member" as const, permission })));
  console.log(
    JSON.stringify({ adminId, userId, sbuId: sbu.id, groupId: group.id, projectKey: project.key }),
  );
  await closeDatabase();
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Unknown error");
  process.exit(1);
});
