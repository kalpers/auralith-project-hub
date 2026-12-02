import { getDatabase } from "../../src/db";
import { organizations } from "../../src/db/schema";
import { ensureOrganization } from "../../src/modules/organization/ensure-organization";

/** The test database's one organization, created on first use. */
export async function getTestOrganizationId(): Promise<string> {
  await ensureOrganization(getDatabase());
  const [row] = await getDatabase().select({ id: organizations.id }).from(organizations);
  return row.id;
}
