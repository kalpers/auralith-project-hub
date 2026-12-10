import type { Database } from "@/db";
import { itemTypes, linkTypes, organizations, priorities, resolutions } from "@/db/schema";
import { withTransaction } from "@/infrastructure/transactions/with-transaction";
import { writeAuditEvent } from "@/modules/auditing/write-audit-event";
import {
  BUILT_IN_LINK_TYPES,
  BUILT_IN_TYPES,
  DEFAULT_PRIORITIES,
  DEFAULT_PRIORITY,
} from "@/modules/work-items/item-rules";
import { DEFAULT_RESOLUTIONS } from "@/modules/workflows/workflow-rules";

/**
 * Creates the installation's one organization if it doesn't exist, with the built-in item types and
 * priorities (Phase 5 D1, C4), resolutions (Phase 6 C5) and link types (Phase 9 D7). Returns whether
 * it did so.
 */
export async function ensureOrganization(database: Database): Promise<{ created: boolean }> {
  return withTransaction(database, async (tx) => {
    const [created] = await tx
      .insert(organizations)
      .values({ name: "My organization" })
      .onConflictDoNothing({ target: organizations.singleton })
      .returning({ id: organizations.id });

    if (!created) return { created: false };

    await tx
      .insert(itemTypes)
      .values(BUILT_IN_TYPES.map((type) => ({ organizationId: created.id, ...type })));
    await tx.insert(priorities).values(
      DEFAULT_PRIORITIES.map((name, index) => ({
        organizationId: created.id,
        name,
        rank: index + 1,
        isDefault: name === DEFAULT_PRIORITY,
      })),
    );
    await tx
      .insert(linkTypes)
      .values(BUILT_IN_LINK_TYPES.map((type) => ({ organizationId: created.id, ...type })));
    await tx.insert(resolutions).values(
      DEFAULT_RESOLUTIONS.map((name, index) => ({
        organizationId: created.id,
        name,
        rank: index + 1,
        isDefault: index === 0,
      })),
    );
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
