import { loadLocalEnv, switchToTestDatabase } from "../../src/config/tooling-env";
import { closeDatabase, getDatabase } from "../../src/db";
import { organizationRoleAssignments, organizations, users } from "../../src/db/schema";
import { ensureOrganization } from "../../src/modules/organization/ensure-organization";
import { hashPassword } from "../../src/modules/auth/password-hash";

/**
 * Accounts for the look-and-feel browser test, made directly in the test database, so that file
 * doesn't depend on what other files did. Prints their IDs. Test database only.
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
  console.log(JSON.stringify({ adminId, userId }));
  await closeDatabase();
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Unknown error");
  process.exit(1);
});
