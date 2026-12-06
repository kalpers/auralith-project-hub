import { randomUUID } from "node:crypto";

import { workItemHistory } from "@/db/schema";
import type { Transaction } from "@/infrastructure/transactions/with-transaction";
import { announceItemChanged } from "@/modules/notifications/notification-events";
import { isDocument, newlyMentioned } from "@/modules/notifications/notification-rules";
import { refreshItemEntry } from "@/modules/search/entries";

import type { RichText } from "./content";
import type { HistoryField } from "./item-rules";

export type HistoryEntry = { field: HistoryField; from: unknown; to: unknown };

/** Fields whose text full-text search holds (Phase 14 D9, D10). */
const SEARCHED_FIELDS: ReadonlySet<HistoryField> = new Set(["created", "summary", "description", "labels"]);

/**
 * Who a save tells besides watchers (Phase 13 D8): people it assigns or newly mentions. Assignment
 * and mentions in the description and long text fields are found in the entries; `assigned` and
 * `mentioned` add those the entries don't show, such as a new item's. `false` tells nobody, for
 * changes made by a published workflow (C5).
 */
export type HistoryNotice = false | { assigned?: string | null; mentioned?: string[] };

/** The people a save assigns and newly mentions, from its entries. */
function namedIn(entries: HistoryEntry[]): { assigned: string | null; mentioned: string[] } {
  let assigned: string | null = null;
  const mentioned = new Set<string>();
  for (const entry of entries) {
    if (entry.field === "assignee" && typeof entry.to === "string") assigned = entry.to;
    if (entry.field === "description") {
      for (const id of newlyMentioned(entry.from as RichText | null, entry.to as RichText | null)) mentioned.add(id);
    }
    if (entry.field === "custom-field") {
      const from = (entry.from as { value?: unknown } | null)?.value;
      const to = (entry.to as { value?: unknown } | null)?.value;
      if (isDocument(to)) {
        for (const id of newlyMentioned(isDocument(from) ? from : null, to)) mentioned.add(id);
      }
    }
  }
  return { assigned, mentioned: [...mentioned] };
}

/**
 * Records one save's changes, in the command's transaction (9.3, D20). Values are IDs for people,
 * types and priorities, and the content itself for text. Rows are never changed. Notices about the
 * save are made after commit, from an outbox event that holds IDs only (Phase 13 D7).
 */
export async function writeHistory(
  tx: Transaction,
  item: { id: string; organizationId: string; projectId: string },
  actorUserId: string,
  entries: HistoryEntry[],
  notice: HistoryNotice = {},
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
  // Search holds the new text in the same transaction (Phase 14 D10).
  if (entries.some((entry) => SEARCHED_FIELDS.has(entry.field))) await refreshItemEntry(tx, item.id);
  if (notice === false) return;
  const named = namedIn(entries);
  await announceItemChanged(tx, item, {
    changeId,
    assigned: notice.assigned ?? named.assigned,
    mentioned: [...new Set([...named.mentioned, ...(notice.mentioned ?? [])])].sort(),
  });
}

/**
 * One change to many items at once, such as a sprint completing (Phase 8 D6): a row per item, each
 * its own change, in one statement. Rows are never changed.
 */
export async function writeHistoryForItems(
  tx: Transaction,
  items: readonly { id: string; organizationId: string; projectId: string }[],
  actorUserId: string,
  entry: (item: { id: string }) => HistoryEntry,
): Promise<void> {
  if (items.length === 0) return;
  await tx.insert(workItemHistory).values(
    items.map((item) => {
      const { field, from, to } = entry(item);
      return {
        organizationId: item.organizationId,
        projectId: item.projectId,
        itemId: item.id,
        changeId: randomUUID(),
        actorUserId,
        field,
        fromValue: from ?? null,
        toValue: to ?? null,
      };
    }),
  );
}
