import { and, eq, sql } from "drizzle-orm";

import { appUrl } from "@/config/runtime";
import type { Database } from "@/db";
import { notifications, users } from "@/db/schema";
import type { Mailer } from "@/infrastructure/email/mailer";
import type { OutboxHandlers } from "@/infrastructure/outbox/dispatch-outbox";
import { withTransaction } from "@/infrastructure/transactions/with-transaction";

import { EMAIL_LATE_HOURS, wantsEmail } from "./notification-rules";
import { notificationEmail } from "./notification-text";
import { loadPreferences } from "./preferences";
import { selectVisible } from "./visible";

/**
 * Sends a notice's email (11.3, D20 to D22), unless it was read, the person can no longer see it or
 * chose not to have it, it is more than 24 hours late, or a later change in its group moved it on.
 */
export function createNotificationEmailHandlers(database: Database, send: Mailer): OutboxHandlers {
  return {
    "notifications.email-due": async ({ payload, signal }) => {
      const id = String(payload.notificationId);
      const message = await withTransaction(database, async (tx) => {
        const [row] = await tx
          .select({
            userId: notifications.userId,
            kind: notifications.kind,
            fields: notifications.fields,
            email: users.email,
            dueAt: sql<string>`${notifications.emailDueAt}::text`,
            // A grouped notice's email waits for the last change (D11); a later event sends it.
            early: sql<boolean>`${notifications.emailDueAt} > clock_timestamp()`,
            late: sql<boolean>`${notifications.emailDueAt} < clock_timestamp() - make_interval(hours => ${EMAIL_LATE_HOURS})`,
          })
          .from(notifications)
          .innerJoin(users, eq(users.id, notifications.userId))
          .where(and(eq(notifications.id, id), eq(users.status, "active"), sql`${notifications.emailDueAt} is not null`))
          .for("update", { of: notifications });
        if (!row || row.early) return undefined;
        const notice =
          row.email && !row.late && wantsEmail((await loadPreferences(tx, row.userId)).email, row.kind, row.fields)
            ? (await selectVisible(tx, row.userId, { unreadOnly: true, where: eq(notifications.id, id), limit: 1 }))[0]
            : undefined;
        if (!notice) {
          await tx.update(notifications).set({ emailDueAt: null }).where(eq(notifications.id, id));
          return undefined;
        }
        return {
          dueAt: row.dueAt,
          mail: {
            to: row.email!,
            ...notificationEmail(notice, { open: appUrl(notice.path), choices: appUrl("/account/notifications") }),
          },
        };
      });
      if (!message) return;
      // A failed send is retried, so the mark is cleared only after it. A change grouped in since
      // set a later time, and its own event sends again.
      await send(message.mail, signal);
      await database
        .update(notifications)
        .set({ emailDueAt: null })
        .where(and(eq(notifications.id, id), sql`${notifications.emailDueAt}::text = ${message.dueAt}`));
    },
  };
}
