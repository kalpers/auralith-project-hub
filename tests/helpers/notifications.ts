import { asc, eq } from "drizzle-orm";

import { getDatabase } from "@/db";
import { notifications } from "@/db/schema";
import { dispatchOutbox } from "@/infrastructure/outbox/dispatch-outbox";
import { createAnnouncementHandlers } from "@/modules/notifications/announce";
import { ANNOUNCE_EVENTS, notificationEventDefinitions } from "@/modules/notifications/notification-events";

/** Makes the notices waiting in the outbox, as the worker does after commit (Phase 13 D7). */
export async function deliverNotices(options: { emailEnabled?: boolean } = {}): Promise<void> {
  const handlers = createAnnouncementHandlers(getDatabase(), options.emailEnabled ?? false);
  while ((await dispatchOutbox(getDatabase(), notificationEventDefinitions, handlers, { events: [...ANNOUNCE_EVENTS], limit: 200 })) > 0) {
    // Until none are left.
  }
}

/** A person's stored notices, oldest first, whatever they may see now. */
export async function storedNotices(userId: string) {
  return getDatabase()
    .select()
    .from(notifications)
    .where(eq(notifications.userId, userId))
    .orderBy(asc(notifications.createdAt), asc(notifications.id));
}
