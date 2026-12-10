import { loadLocalEnv, switchToTestDatabase } from "../../src/config/tooling-env";
import { closeDatabase, getDatabase } from "../../src/db";
import { organizationRoleAssignments, organizations, sbuMemberships, sbus, users } from "../../src/db/schema";
import { hashPassword } from "../../src/modules/auth/password-hash";
import { ensureOrganization } from "../../src/modules/organization/ensure-organization";

/**
 * Accounts for the canonical scenario (`README.md` 10, Phase 21 D1), and nothing else: an
 * organization admin with no SBU, the admin of a second SBU, and in the first SBU its admin (the
 * lead), two developers and a reader. Projects, groups, items and grants are all made on the
 * screens. Prints both SBUs' IDs. Test database only.
 */
async function main() {
  const [orgAdmin, lead, firstDev, secondDev, reader, otherAdmin, password] = process.argv.slice(2);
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
  const orla = await make(orgAdmin, "Orla Quinn");
  const sana = await make(lead, "Sana Lindqvist");
  const dan = await make(firstDev, "Dan Ferreira");
  const eve = await make(secondDev, "Eve Okoro");
  const rae = await make(reader, "Rae Whitlock");
  const tom = await make(otherAdmin, "Tom Ashby");
  await database.insert(organizationRoleAssignments).values({ organizationId, userId: orla.id, role: "admin" });

  const [north] = await database.insert(sbus).values({ organizationId, name: "Canon North" }).returning();
  const [south] = await database.insert(sbus).values({ organizationId, name: "Canon South" }).returning();
  await database.insert(sbuMemberships).values([
    { organizationId, sbuId: north.id, userId: sana.id, role: "admin" },
    { organizationId, sbuId: north.id, userId: dan.id, role: "member" },
    { organizationId, sbuId: north.id, userId: eve.id, role: "member" },
    { organizationId, sbuId: north.id, userId: rae.id, role: "member" },
    { organizationId, sbuId: south.id, userId: tom.id, role: "admin" },
  ]);
  console.log(JSON.stringify({ north: north.id, south: south.id }));
  await closeDatabase();
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Unknown error");
  process.exit(1);
});
