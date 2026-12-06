import { and, asc, eq, inArray, isNull, or, sql } from "drizzle-orm";

import type { Database } from "@/db";
import { itemWatches, notificationPreferences, users } from "@/db/schema";
import { withTransaction, type Transaction } from "@/infrastructure/transactions/with-transaction";
import type { Actor } from "@/modules/permissions/authorize";
import { holdsOnItem, requireItemPermission } from "@/modules/permissions/item-access";

/** Watcher names shown at most (D4). */
const MAX_NAMES = 200;

/**
 * Makes people watch an item they reported, are assigned or commented on (11.1, D2), unless they
 * turned that off or muted the item (D3). Called in the command's transaction. Gives no access.
 */
export async function autoWatch(
  tx: Transaction,
  item: { id: string; organizationId: string },
  userIds: readonly (string | null | undefined)[],
): Promise<void> {
  const ids = [...new Set(userIds.filter((id): id is string => Boolean(id)))];
  if (ids.length === 0) return;
  const people = await tx
    .select({ id: users.id })
    .from(users)
    .leftJoin(notificationPreferences, eq(notificationPreferences.userId, users.id))
    .where(
      and(
        inArray(users.id, ids),
        eq(users.status, "active"),
        or(isNull(notificationPreferences.id), eq(notificationPreferences.autoWatch, true)),
      ),
    );
  if (people.length === 0) return;
  await tx
    .insert(itemWatches)
    .values(
      people.map(({ id }) => ({
        organizationId: item.organizationId,
        userId: id,
        itemId: item.id,
        state: "watching" as const,
      })),
    )
    .onConflictDoNothing();
}

export type ItemWatch = {
  watching: boolean;
  /** Active people watching who can still view the item (D4). */
  watchers: { id: string; name: string }[];
  /** Beyond those listed. */
  more: number;
};

/** Watchers of an item, and whether the reader is one, for anyone who can view it (D1, D4). */
export async function readItemWatch(tx: Transaction, userId: string, itemId: string): Promise<ItemWatch> {
  const rows = await tx
    .select({ id: users.id, name: users.name })
    .from(itemWatches)
    .innerJoin(users, eq(users.id, itemWatches.userId))
    .where(
      and(
        eq(itemWatches.itemId, itemId),
        eq(itemWatches.state, "watching"),
        eq(users.status, "active"),
        holdsOnItem(sql`${users.id}`, itemId, "project.browse"),
      ),
    )
    .orderBy(asc(sql`lower(${users.name})`), asc(users.id))
    .limit(MAX_NAMES + 1);
  const [{ total }] = await tx
    .select({ total: sql<number>`count(*)::int` })
    .from(itemWatches)
    .innerJoin(users, eq(users.id, itemWatches.userId))
    .where(
      and(
        eq(itemWatches.itemId, itemId),
        eq(itemWatches.state, "watching"),
        eq(users.status, "active"),
        holdsOnItem(sql`${users.id}`, itemId, "project.browse"),
      ),
    );
  const [own] = await tx
    .select({ state: itemWatches.state })
    .from(itemWatches)
    .where(and(eq(itemWatches.itemId, itemId), eq(itemWatches.userId, userId)));
  const watchers = rows.slice(0, MAX_NAMES);
  return { watching: own?.state === "watching", watchers, more: total - watchers.length };
}

export async function getItemWatch(database: Database, actor: Actor | null, itemId: string): Promise<ItemWatch> {
  return withTransaction(database, async (tx) => {
    const { user, item } = await requireItemPermission(tx, actor, { id: itemId }, "project.browse");
    return readItemWatch(tx, user.id, item.id);
  });
}

/**
 * Watching or unwatching for oneself, by anyone who can view the item (D1). Unwatching is
 * remembered, so automatic watching doesn't add it back (D3). No live event (D27), no audit (D26).
 */
export async function setItemWatch(
  database: Database,
  actor: Actor | null,
  input: { itemId: string; watching: boolean },
): Promise<void> {
  await withTransaction(database, async (tx) => {
    const { user, item } = await requireItemPermission(tx, actor, { id: input.itemId }, "project.browse");
    const state = input.watching ? ("watching" as const) : ("muted" as const);
    await tx
      .insert(itemWatches)
      .values({ organizationId: item.organizationId, userId: user.id, itemId: item.id, state })
      .onConflictDoUpdate({ target: [itemWatches.userId, itemWatches.itemId], set: { state } });
  });
}
