import { eq, sql } from "drizzle-orm";

import { workItems } from "@/db/schema";
import type { Transaction } from "@/infrastructure/transactions/with-transaction";
import { announceItemChange } from "@/modules/live-updates/live-events";
import type { ItemRow } from "@/modules/permissions/item-access";

/**
 * After a comment or work log changes (Phase 12 D12, D20): the item's `updated_at` moves, so
 * "recently updated" notices it, and open screens hear of it after commit, IDs only. The version
 * goes up only when the item's own fields changed (`version: true`). Called in the change's
 * transaction, once its access has been checked.
 */
export async function touchItem(
  tx: Transaction,
  item: Pick<ItemRow, "id" | "projectId" | "parentId">,
  options: { version?: boolean; updated?: boolean } = {},
): Promise<void> {
  if (options.updated !== false) {
    await tx
      .update(workItems)
      .set({
        updatedAt: sql`now()`,
        ...(options.version && { version: sql`${workItems.version} + 1` }),
      })
      .where(eq(workItems.id, item.id));
  }
  await announceItemChange(tx, {
    projectId: item.projectId,
    itemId: item.id,
    parentId: item.parentId,
    change: "updated",
  });
}
