import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { z } from "zod";

import { notifications } from "@/db/schema";
import { writeOutboxEvent } from "@/infrastructure/outbox/write-outbox-event";
import type { Transaction } from "@/infrastructure/transactions/with-transaction";

import type { NotificationKind } from "./notification-kinds";
import { GROUP_WINDOW_SECONDS, MAX_NAMED, mergeFields } from "./notification-rules";

const people = z.array(z.uuid()).max(MAX_NAMED);

/**
 * Written by commands in their own transaction, delivered after commit (D7). IDs only: names,
 * summaries and access are looked up when notices are made, and again when they are read.
 */
export const notificationEventDefinitions = {
  // One save's history rows, with the people it newly mentions or assigns (D8).
  "notifications.item-changed": z.strictObject({
    itemId: z.uuid(),
    changeId: z.uuid(),
    mentioned: people,
    assigned: z.uuid().nullable(),
  }),
  // Edited: only the newly mentioned are told (D8).
  "notifications.comment-added": z.strictObject({
    commentId: z.uuid(),
    mentioned: people,
    edited: z.boolean(),
  }),
  // The people assigned items in the sprint when it changed (C1).
  "notifications.sprint-changed": z.strictObject({
    sprintId: z.uuid(),
    change: z.enum(["started", "completed"]),
    actorUserId: z.uuid(),
    assignees: people,
  }),
  "notifications.access-requested": z.strictObject({ requestId: z.uuid() }),
  "notifications.restriction-removed": z.strictObject({ itemId: z.uuid(), actorUserId: z.uuid() }),
  "notifications.email-due": z.strictObject({ notificationId: z.uuid() }),
  // A finished bulk edit: one notice per person for all of it (Phase 14 C5).
  "notifications.bulk-changed": z.strictObject({ jobId: z.uuid(), actorUserId: z.uuid() }),
};

/** Events that make notices, as opposed to sending email. */
export const ANNOUNCE_EVENTS = [
  "notifications.item-changed",
  "notifications.comment-added",
  "notifications.sprint-changed",
  "notifications.access-requested",
  "notifications.restriction-removed",
  "notifications.bulk-changed",
] as const;

type Org = { organizationId: string };

export async function announceItemChanged(
  tx: Transaction,
  item: Org & { id: string },
  payload: { changeId: string; mentioned: string[]; assigned: string | null },
): Promise<void> {
  await writeOutboxEvent(tx, notificationEventDefinitions, {
    organizationId: item.organizationId,
    event: "notifications.item-changed",
    payload: { itemId: item.id, ...payload, mentioned: payload.mentioned.slice(0, MAX_NAMED) },
  });
}

export async function announceComment(
  tx: Transaction,
  item: Org,
  payload: { commentId: string; mentioned: string[]; edited: boolean },
): Promise<void> {
  // An edit that mentions nobody new tells nobody.
  if (payload.edited && payload.mentioned.length === 0) return;
  await writeOutboxEvent(tx, notificationEventDefinitions, {
    organizationId: item.organizationId,
    event: "notifications.comment-added",
    payload: { ...payload, mentioned: payload.mentioned.slice(0, MAX_NAMED) },
  });
}

export async function announceSprint(
  tx: Transaction,
  project: Org,
  payload: { sprintId: string; change: "started" | "completed"; actorUserId: string; assignees: string[] },
): Promise<void> {
  const assignees = payload.assignees.filter((id) => id !== payload.actorUserId).slice(0, MAX_NAMED);
  if (assignees.length === 0) return;
  await writeOutboxEvent(tx, notificationEventDefinitions, {
    organizationId: project.organizationId,
    event: "notifications.sprint-changed",
    payload: { ...payload, assignees },
  });
}

export async function announceAccessRequest(tx: Transaction, request: Org & { id: string }): Promise<void> {
  await writeOutboxEvent(tx, notificationEventDefinitions, {
    organizationId: request.organizationId,
    event: "notifications.access-requested",
    payload: { requestId: request.id },
  });
}

export async function announceRestrictionRemoved(
  tx: Transaction,
  item: Org & { id: string },
  actorUserId: string,
): Promise<void> {
  await writeOutboxEvent(tx, notificationEventDefinitions, {
    organizationId: item.organizationId,
    event: "notifications.restriction-removed",
    payload: { itemId: item.id, actorUserId },
  });
}

export async function announceBulkChanged(
  tx: Transaction,
  job: Org & { jobId: string; actorUserId: string },
): Promise<void> {
  await writeOutboxEvent(tx, notificationEventDefinitions, {
    organizationId: job.organizationId,
    event: "notifications.bulk-changed",
    payload: { jobId: job.jobId, actorUserId: job.actorUserId },
  });
}

/** Queues a notice's email. Its row says when it is due. */
async function queueEmail(tx: Transaction, notice: Org & { id: string }, delaySeconds: number): Promise<void> {
  await writeOutboxEvent(tx, notificationEventDefinitions, {
    organizationId: notice.organizationId,
    event: "notifications.email-due",
    payload: { notificationId: notice.id },
    delaySeconds,
  });
}

const dueIn = (seconds: number) => sql`clock_timestamp() + make_interval(secs => ${seconds})`;

export type NewNotification = {
  organizationId: string;
  userId: string;
  kind: NotificationKind;
  projectId: string;
  itemId?: string | null;
  sprintId?: string | null;
  actorUserId: string | null;
  commentId?: string | null;
  accessRequestId?: string | null;
  bulkJobId?: string | null;
  fields?: string[];
  dueDate?: string | null;
  sourceEventId?: string | null;
};

/** Adds a notice and queues its email. A repeat of the same event or reminder adds nothing (D24). */
export async function addNotification(
  tx: Transaction,
  values: NewNotification,
  emailEnabled: boolean,
): Promise<void> {
  const [created] = await tx
    .insert(notifications)
    .values({ ...values, updatedAt: sql`clock_timestamp()`, emailDueAt: emailEnabled ? dueIn(0) : null })
    .onConflictDoNothing()
    .returning({ id: notifications.id, organizationId: notifications.organizationId });
  if (created && emailEnabled) await queueEmail(tx, created, 0);
}

/**
 * Comments and changes by one person to one item within 2 minutes share one unread notice (11.4,
 * D11). Its email waits 2 minutes from the last of them, so it covers the group.
 */
export async function addGroupedNotification(
  tx: Transaction,
  values: NewNotification & { kind: "commented" | "changed"; itemId: string; actorUserId: string },
  emailEnabled: boolean,
): Promise<void> {
  if (values.sourceEventId) {
    const [repeat] = await tx
      .select({ id: notifications.id })
      .from(notifications)
      .where(and(eq(notifications.userId, values.userId), eq(notifications.sourceEventId, values.sourceEventId)));
    if (repeat) return;
  }
  const [open] = await tx
    .select({ id: notifications.id, fields: notifications.fields })
    .from(notifications)
    .where(
      and(
        eq(notifications.userId, values.userId),
        eq(notifications.itemId, values.itemId),
        eq(notifications.actorUserId, values.actorUserId),
        eq(notifications.kind, values.kind),
        isNull(notifications.readAt),
        gt(notifications.updatedAt, sql`clock_timestamp() - make_interval(secs => ${GROUP_WINDOW_SECONDS})`),
      ),
    )
    .limit(1)
    .for("update");
  if (!open) {
    const [created] = await tx
      .insert(notifications)
      .values({
        ...values,
        updatedAt: sql`clock_timestamp()`,
        emailDueAt: emailEnabled ? dueIn(GROUP_WINDOW_SECONDS) : null,
      })
      .onConflictDoNothing()
      .returning({ id: notifications.id, organizationId: notifications.organizationId });
    if (created && emailEnabled) await queueEmail(tx, created, GROUP_WINDOW_SECONDS);
    return;
  }
  await tx
    .update(notifications)
    .set({
      fields: mergeFields(open.fields, values.fields ?? []),
      ...(values.commentId && { commentId: values.commentId }),
      sourceEventId: values.sourceEventId ?? null,
      updatedAt: sql`clock_timestamp()`,
      ...(emailEnabled && { emailDueAt: dueIn(GROUP_WINDOW_SECONDS) }),
    })
    .where(eq(notifications.id, open.id));
  if (emailEnabled) await queueEmail(tx, { id: open.id, organizationId: values.organizationId }, GROUP_WINDOW_SECONDS);
}
