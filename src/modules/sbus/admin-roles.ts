import { and, eq } from "drizzle-orm";

import { sbuMemberships } from "@/db/schema";
import type { Transaction } from "@/infrastructure/transactions/with-transaction";
import { writeAuditEvent } from "@/modules/auditing/write-audit-event";
import type { Actor } from "@/modules/permissions/authorize";

/** For deactivation (Phase 4 D9). Reactivating someone doesn't make them an SBU admin again. */
export async function removeSbuAdminRoles(
  tx: Transaction,
  actor: Actor,
  user: { id: string; organizationId: string },
): Promise<void> {
  const removed = await tx
    .update(sbuMemberships)
    .set({ role: "member" })
    .where(and(eq(sbuMemberships.userId, user.id), eq(sbuMemberships.role, "admin")))
    .returning({ sbuId: sbuMemberships.sbuId });
  for (const { sbuId } of removed) {
    await writeAuditEvent(tx, {
      organizationId: user.organizationId,
      event: "sbus.admin-removed",
      actor: { type: "user", userId: actor.userId },
      target: { type: "sbu", id: sbuId },
      sbuId,
      details: { userId: user.id },
      requestId: actor.requestId,
    });
  }
}
