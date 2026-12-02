import type { Database } from "@/db";
import { organizations } from "@/db/schema";
import { withTransaction } from "@/infrastructure/transactions/with-transaction";
import { writeAuditEvent } from "@/modules/auditing/write-audit-event";

/** Creates the installation's one organization if it doesn't exist. Returns whether it did so. */
export async function ensureOrganization(database: Database): Promise<{ created: boolean }> {
  return withTransaction(database, async (tx) => {
    const [created] = await tx
      .insert(organizations)
      .values({ name: "My organization" })
      .onConflictDoNothing({ target: organizations.singleton })
      .returning({ id: organizations.id });

    if (!created) return { created: false };

    await writeAuditEvent(tx, {
      organizationId: created.id,
      event: "organization.created",
      actor: { type: "system" },
      target: { type: "organization", id: created.id },
      details: {},
    });
    return { created: true };
  });
}
