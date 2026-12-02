import { loadLocalEnv, switchToTestDatabase } from "../../src/config/tooling-env";
import { closeDatabase, getDatabase } from "../../src/db";
import {
  organizationRoleAssignments,
  organizations,
  sbuMemberships,
  sbus,
  users,
} from "../../src/db/schema";
import { hashPassword } from "../../src/modules/auth/password-hash";
import { ensureOrganization } from "../../src/modules/organization/ensure-organization";

/**
 * Accounts for the projects browser test (Phase 4), made directly in the test database: an
 * organization admin, a person who will run an SBU, and a member of another SBU. Test database only.
 */
async function main() {
  const [organizationAdminEmail, sbuAdminEmail, otherEmail, password] = process.argv.slice(2);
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
  const organizationAdminId = await make(organizationAdminEmail, "Orla Okafor");
  await make(sbuAdminEmail, "Sana Sato");
  const otherId = await make(otherEmail, "Omar Ortiz");
  await database
    .insert(organizationRoleAssignments)
    .values({ organizationId, userId: organizationAdminId, role: "admin" });
  const [other] = await database
    .insert(sbus)
    .values({ organizationId, name: "Harbor Operations" })
    .returning({ id: sbus.id });
  await database
    .insert(sbuMemberships)
    .values({ organizationId, sbuId: other.id, userId: otherId, role: "member" });
  await closeDatabase();
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Unknown error");
  process.exit(1);
});
