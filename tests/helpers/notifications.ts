import { setTimeout as delay } from "node:timers/promises";

import { and, asc, eq, inArray } from "drizzle-orm";

import { getDatabase } from "@/db";
import { backgroundJobs, notifications, outboxEvents } from "@/db/schema";
import { jobKinds } from "@/infrastructure/jobs/job-kinds";
import { runJobs } from "@/infrastructure/jobs/run-jobs";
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

/**
 * Runs waiting jobs of the given kinds and makes waiting notices, until none of either is queued,
 * running or waiting, for the browser tests. The test web server runs the background worker too,
 * which may claim a job or a notice first; this waits for it rather than racing it.
 */
export async function settleBackgroundWork(kinds: string[], timeoutMs = 60_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (kinds.length > 0) {
      await runJobs(getDatabase(), jobKinds, { kinds, limit: 20, maxMilliseconds: 60_000, maxBatches: 100 });
    }
    await deliverNotices();
    const [busy] =
      kinds.length === 0
        ? []
        : await getDatabase()
            .select({ id: backgroundJobs.id })
            .from(backgroundJobs)
            .where(and(inArray(backgroundJobs.kind, kinds), inArray(backgroundJobs.status, ["queued", "running"])))
            .limit(1);
    const [waiting] = await getDatabase()
      .select({ id: outboxEvents.id })
      .from(outboxEvents)
      .where(and(inArray(outboxEvents.event, [...ANNOUNCE_EVENTS]), inArray(outboxEvents.status, ["pending", "processing"])))
      .limit(1);
    if (!busy && !waiting) return;
    if (Date.now() > deadline) throw new Error("Background work didn't finish in time");
    await delay(250);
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
