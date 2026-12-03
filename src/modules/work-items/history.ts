import { randomUUID } from "node:crypto";

import { workItemHistory } from "@/db/schema";
import type { Transaction } from "@/infrastructure/transactions/with-transaction";

import type { HistoryField } from "./item-rules";

export type HistoryEntry = { field: HistoryField; from: unknown; to: unknown };

/**
 * Records one save's changes, in the command's transaction (9.3, D20). Values are IDs for people,
 * types and priorities, and the content itself for text. Rows are never changed.
 */
export async function writeHistory(
  tx: Transaction,
  item: { id: string; organizationId: string; projectId: string },
  actorUserId: string,
  entries: HistoryEntry[],
): Promise<void> {
  if (entries.length === 0) return;
  const changeId = randomUUID();
  await tx.insert(workItemHistory).values(
    entries.map((entry) => ({
      organizationId: item.organizationId,
      projectId: item.projectId,
      itemId: item.id,
      changeId,
      actorUserId,
      field: entry.field,
      fromValue: entry.from ?? null,
      toValue: entry.to ?? null,
    })),
  );
}
