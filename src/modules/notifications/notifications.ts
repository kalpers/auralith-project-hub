import { and, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import { z } from "zod";

import type { Database } from "@/db";
import { itemDueReminders, notifications } from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import { withTransaction, type Transaction } from "@/infrastructure/transactions/with-transaction";
import { requireUser, type Actor } from "@/modules/permissions/authorize";

import { COUNTED, KEPT_DAYS, PAGE_SIZE } from "./notification-rules";
import { notificationText } from "./notification-text";
import { selectVisible, unreadIds } from "./visible";

// A person's own notices (11.3, D15 to D19). Another person's notice, and one about something the
// reader can no longer see, are both missing.

const listInput = z.strictObject({
  unreadOnly: z.boolean(),
  before: z.uuid().optional(),
});

/** The actor's notices, newest first, 50 at a time (D16). */
export async function listNotifications(
  database: Database,
  actor: Actor | null,
  input: z.input<typeof listInput>,
) {
  const { unreadOnly, before } = listInput.parse(input);
  return withTransaction(database, async (tx) => {
    const user = await requireUser(tx, actor);
    const rows = await selectVisible(tx, user.id, {
      unreadOnly,
      // Compared in the database, which keeps more of the time than a date here does.
      where: before
        ? sql`(${notifications.updatedAt}, ${notifications.id}) < (select l.updated_at, l.id from notifications l where l.id = ${before} and l.user_id = ${user.id})`
        : undefined,
      limit: PAGE_SIZE + 1,
    });
    const shown = rows.slice(0, PAGE_SIZE).map((row) => ({
      id: row.id,
      kind: row.kind,
      text: notificationText(row),
      excerpt: row.excerpt,
      actor: row.actor,
      key: row.key,
      read: row.readAt !== null,
      updatedAt: row.updatedAt,
    }));
    return { notifications: shown, before: rows.length > PAGE_SIZE ? shown.at(-1)!.id : undefined };
  });
}

/** Unread notices the actor may see, counted up to 100 (D16). */
export async function countUnread(database: Database, actor: Actor | null): Promise<number> {
  return withTransaction(database, async (tx) => {
    const user = await requireUser(tx, actor);
    return (await unreadIds(tx, user.id, { limit: COUNTED })).length;
  });
}

async function markRead(tx: Transaction, userId: string, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  await tx
    .update(notifications)
    .set({ readAt: sql`clock_timestamp()` })
    .where(and(eq(notifications.userId, userId), inArray(notifications.id, ids), isNull(notifications.readAt)));
}

/** Marks a notice read and says where it leads (D18). Always by POST. */
export async function openNotification(
  database: Database,
  actor: Actor | null,
  notificationId: string,
): Promise<{ path: string }> {
  const id = z.uuid().safeParse(notificationId);
  return withTransaction(database, async (tx) => {
    const user = await requireUser(tx, actor);
    if (!id.success) throw new AppError("not_found");
    const [found] = await selectVisible(tx, user.id, { where: eq(notifications.id, id.data), limit: 1 });
    if (!found) throw new AppError("not_found");
    await markRead(tx, user.id, [found.id]);
    return { path: found.path };
  });
}

export async function markNotificationRead(
  database: Database,
  actor: Actor | null,
  notificationId: string,
): Promise<void> {
  await openNotification(database, actor, notificationId);
}

/** Those the actor can see. Hidden ones stay unread, and come back unread if access returns. */
export async function markAllRead(database: Database, actor: Actor | null): Promise<void> {
  await withTransaction(database, async (tx) => {
    const user = await requireUser(tx, actor);
    await markRead(tx, user.id, await unreadIds(tx, user.id));
  });
}

/** For the hourly cleanup (D19). Reminder records for dates long past go too. */
export async function deleteOldNotifications(database: Database): Promise<void> {
  await database
    .delete(notifications)
    .where(sql`${notifications.updatedAt} < clock_timestamp() - make_interval(days => ${KEPT_DAYS})`);
  await database
    .delete(itemDueReminders)
    .where(lt(itemDueReminders.dueDate, sql`(current_date - ${KEPT_DAYS}::int)`));
}
