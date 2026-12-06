import { and, asc, eq, inArray, ne, notExists, sql } from "drizzle-orm";

import type { Database } from "@/db";
import {
  backgroundJobs,
  bulkEditItems,
  itemAccessRequests,
  itemComments,
  itemDueReminders,
  itemWatches,
  organizations,
  sprints,
  users,
  workflowStatuses,
  workItemHistory,
  workItemRestrictions,
  workItems,
} from "@/db/schema";
import type { OutboxHandlers } from "@/infrastructure/outbox/dispatch-outbox";
import { withTransaction, type Transaction } from "@/infrastructure/transactions/with-transaction";
import { getItemPermissions, holdsOnItem } from "@/modules/permissions/item-access";
import { holdsOnProject } from "@/modules/permissions/project-access";

import { addGroupedNotification, addNotification, notificationEventDefinitions } from "./notification-events";
import type { NotificationKind } from "./notification-kinds";
import { changedFields, chooseReasons, dueDateToRemind, REMIND_BATCH } from "./notification-rules";

// Turns events written by commands into notices, after commit (D7). Each event is one transaction
// with no network calls. Access is checked for each person now, and again whenever a notice is
// read or emailed (D15).

/** Notices about one item take turns, so grouping (D11) sees the one before. */
async function lockItemNotices(tx: Transaction, itemId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`notify:${itemId}`}, 0))`);
}

/** Active, and kept so until this transaction ends: anonymizing deletes notices. */
async function isActive(tx: Transaction, userId: string): Promise<boolean> {
  const [person] = await tx
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.id, userId), eq(users.status, "active")))
    .for("share");
  return Boolean(person);
}

async function mayView(tx: Transaction, userId: string, itemId: string): Promise<boolean> {
  return (await isActive(tx, userId)) && (await getItemPermissions(tx, userId, itemId)).has("project.browse");
}

async function watchersOf(tx: Transaction, itemId: string) {
  return tx
    .select({ userId: itemWatches.userId, state: itemWatches.state })
    .from(itemWatches)
    .where(eq(itemWatches.itemId, itemId))
    .orderBy(asc(itemWatches.userId));
}

type Item = typeof workItems.$inferSelect;

async function loadItem(tx: Transaction, itemId: string): Promise<Item | undefined> {
  const [item] = await tx.select().from(workItems).where(eq(workItems.id, itemId));
  return item;
}

/** Tells watchers, the newly assigned and the newly mentioned of one save (D8 to D11, C5). */
async function itemChanged(
  tx: Transaction,
  event: { id: string; itemId: string; changeId: string; mentioned: string[]; assigned: string | null },
  emailEnabled: boolean,
): Promise<void> {
  await lockItemNotices(tx, event.itemId);
  const item = await loadItem(tx, event.itemId);
  if (!item) return;
  const rows = await tx
    .select({
      field: workItemHistory.field,
      fromValue: workItemHistory.fromValue,
      toValue: workItemHistory.toValue,
      actorUserId: workItemHistory.actorUserId,
    })
    .from(workItemHistory)
    .where(and(eq(workItemHistory.itemId, item.id), eq(workItemHistory.changeId, event.changeId)))
    .orderBy(asc(workItemHistory.occurredAt), asc(workItemHistory.id));
  if (rows.length === 0) return;
  const actorUserId = rows[0].actorUserId;
  const fields = changedFields(rows);
  const reasons = chooseReasons({
    actorUserId,
    assigned: event.assigned,
    mentioned: event.mentioned,
    watchers: await watchersOf(tx, item.id),
    watcherKind: fields.length > 0 ? "changed" : null,
  });
  for (const [userId, kind] of reasons) {
    if (!(await mayView(tx, userId, item.id))) continue;
    const values = {
      organizationId: item.organizationId,
      userId,
      projectId: item.projectId,
      itemId: item.id,
      actorUserId,
      sourceEventId: event.id,
    };
    if (kind === "changed") await addGroupedNotification(tx, { ...values, kind, fields }, emailEnabled);
    else await addNotification(tx, { ...values, kind }, emailEnabled);
  }
}

/** Tells watchers of a new comment, and the newly mentioned of a new or edited one (D8, D9). */
async function commentAdded(
  tx: Transaction,
  event: { id: string; commentId: string; mentioned: string[]; edited: boolean },
  emailEnabled: boolean,
): Promise<void> {
  const [found] = await tx
    .select({ itemId: itemComments.itemId })
    .from(itemComments)
    .where(eq(itemComments.id, event.commentId));
  if (!found) return;
  await lockItemNotices(tx, found.itemId);
  const [comment] = await tx.select().from(itemComments).where(eq(itemComments.id, event.commentId));
  if (!comment || comment.deletedAt) return;
  const item = await loadItem(tx, comment.itemId);
  if (!item) return;
  const reasons = chooseReasons({
    actorUserId: comment.authorUserId,
    mentioned: event.mentioned,
    watchers: event.edited ? [] : await watchersOf(tx, item.id),
    watcherKind: event.edited ? null : "commented",
  });
  for (const [userId, kind] of reasons) {
    if (!(await mayView(tx, userId, item.id))) continue;
    const values = {
      organizationId: item.organizationId,
      userId,
      projectId: item.projectId,
      itemId: item.id,
      actorUserId: comment.authorUserId,
      commentId: comment.id,
      sourceEventId: event.id,
    };
    if (kind === "commented") await addGroupedNotification(tx, { ...values, kind }, emailEnabled);
    else await addNotification(tx, { ...values, kind }, emailEnabled);
  }
}

/**
 * Tells the people assigned items in a sprint that it started or completed (C1, D13): those who can
 * still view one of their items that is or was in it.
 */
async function sprintChanged(
  tx: Transaction,
  event: { id: string; sprintId: string; change: "started" | "completed"; actorUserId: string; assignees: string[] },
  emailEnabled: boolean,
): Promise<void> {
  const [sprint] = await tx.select().from(sprints).where(eq(sprints.id, event.sprintId));
  if (!sprint) return;
  const kind: NotificationKind = event.change === "started" ? "sprint_started" : "sprint_completed";
  for (const userId of event.assignees) {
    if (userId === event.actorUserId || !(await isActive(tx, userId))) continue;
    const [theirs] = await tx
      .select({ id: workItems.id })
      .from(workItems)
      .where(
        and(
          eq(workItems.assigneeUserId, userId),
          eq(workItems.projectId, sprint.projectId),
          // In it, a subtask of an item in it, or moved out of it when it completed.
          sql`(${workItems.sprintId} = ${sprint.id}
            or ${workItems.parentId} in (select p.id from work_items p where p.sprint_id = ${sprint.id})
            or exists (
              select 1 from work_item_history h
              where h.item_id in (${workItems.id}, ${workItems.parentId}) and h.field = 'sprint'
                and h.from_value = to_jsonb(${sprint.id}::text)
            ))`,
          holdsOnItem(sql`${userId}::uuid`, sql`${workItems.id}`, "project.browse"),
        ),
      )
      .limit(1);
    if (!theirs) continue;
    await addNotification(
      tx,
      {
        organizationId: sprint.organizationId,
        userId,
        kind,
        projectId: sprint.projectId,
        sprintId: sprint.id,
        actorUserId: event.actorUserId,
        sourceEventId: event.id,
      },
      emailEnabled,
    );
  }
}

/**
 * Tells the people who may answer an access request (12.7, D14): the project's administrators, and
 * whoever set the item's restriction while they can still edit it (Phase 5 C6).
 */
async function accessRequested(
  tx: Transaction,
  event: { id: string; requestId: string },
  emailEnabled: boolean,
): Promise<void> {
  const [request] = await tx.select().from(itemAccessRequests).where(eq(itemAccessRequests.id, event.requestId));
  if (!request || request.state !== "open") return;
  const answerers = await tx
    .select({ id: users.id })
    .from(users)
    .where(
      and(
        eq(users.organizationId, request.organizationId),
        eq(users.status, "active"),
        ne(users.id, request.requesterUserId),
        sql`(${holdsOnProject(sql`${users.id}`, request.projectId, "project.administer")} or (
          exists (select 1 from ${workItemRestrictions} r where r.item_id = ${request.itemId} and r.set_by_user_id = ${users.id})
          and ${holdsOnItem(sql`${users.id}`, request.itemId, "items.edit")}
        ))`,
      ),
    )
    .orderBy(asc(users.id));
  for (const person of answerers) {
    if (!(await isActive(tx, person.id))) continue;
    await addNotification(
      tx,
      {
        organizationId: request.organizationId,
        userId: person.id,
        kind: "access_requested",
        projectId: request.projectId,
        itemId: request.itemId,
        actorUserId: request.requesterUserId,
        accessRequestId: request.id,
        sourceEventId: event.id,
      },
      emailEnabled,
    );
  }
}

/** Tells the reporter that a project admin removed an item's restriction (12.6, D14). */
async function restrictionRemoved(
  tx: Transaction,
  event: { id: string; itemId: string; actorUserId: string },
  emailEnabled: boolean,
): Promise<void> {
  const item = await loadItem(tx, event.itemId);
  if (!item || item.reporterUserId === event.actorUserId) return;
  if (!(await mayView(tx, item.reporterUserId, item.id))) return;
  await addNotification(
    tx,
    {
      organizationId: item.organizationId,
      userId: item.reporterUserId,
      kind: "restriction_removed",
      projectId: item.projectId,
      itemId: item.id,
      actorUserId: event.actorUserId,
      sourceEventId: event.id,
    },
    emailEnabled,
  );
}

/**
 * Tells people of a finished bulk edit once (Phase 14 C5): those it assigned items to, and watchers
 * of the items it changed, each who can view at least one of them. Not the person who made it.
 */
async function bulkChanged(
  tx: Transaction,
  event: { id: string; jobId: string; actorUserId: string },
  emailEnabled: boolean,
): Promise<void> {
  const [job] = await tx
    .select({ organizationId: backgroundJobs.organizationId, input: backgroundJobs.input })
    .from(backgroundJobs)
    .where(eq(backgroundJobs.id, event.jobId));
  if (!job) return;
  const changes = (job.input as { changes?: { field?: string; value?: unknown }[] }).changes ?? [];
  const assigned = changes.find((change) => change.field === "assignee")?.value;
  const changedItems = tx
    .select({ itemId: bulkEditItems.itemId })
    .from(bulkEditItems)
    .where(and(eq(bulkEditItems.jobId, event.jobId), eq(bulkEditItems.outcome, "changed")));
  const watchers = await tx
    .selectDistinct({ userId: itemWatches.userId })
    .from(itemWatches)
    .where(and(inArray(itemWatches.itemId, changedItems), eq(itemWatches.state, "watching")));
  const people = new Set(watchers.map((row) => row.userId));
  if (typeof assigned === "string") people.add(assigned);
  people.delete(event.actorUserId);
  for (const userId of [...people].sort()) {
    if (!(await isActive(tx, userId))) continue;
    // One of the changed items they can view gives the notice its project.
    const [seen] = await tx
      .select({ projectId: workItems.projectId })
      .from(bulkEditItems)
      .innerJoin(workItems, eq(workItems.id, bulkEditItems.itemId))
      .where(
        and(
          eq(bulkEditItems.jobId, event.jobId),
          eq(bulkEditItems.outcome, "changed"),
          holdsOnItem(sql`${userId}::uuid`, sql`${workItems.id}`, "project.browse"),
        ),
      )
      .orderBy(asc(bulkEditItems.position))
      .limit(1);
    if (!seen) continue;
    await addNotification(
      tx,
      {
        organizationId: job.organizationId,
        userId,
        kind: "bulk_changed",
        projectId: seen.projectId,
        bulkJobId: event.jobId,
        actorUserId: event.actorUserId,
        fields: userId === assigned ? ["assigned"] : [],
        sourceEventId: event.id,
      },
      emailEnabled,
    );
  }
}

export function createAnnouncementHandlers(database: Database, emailEnabled: boolean): OutboxHandlers {
  const defs = notificationEventDefinitions;
  return {
    "notifications.item-changed": async ({ eventId, payload }) => {
      const event = defs["notifications.item-changed"].parse(payload);
      await withTransaction(database, (tx) => itemChanged(tx, { id: eventId, ...event }, emailEnabled));
    },
    "notifications.comment-added": async ({ eventId, payload }) => {
      const event = defs["notifications.comment-added"].parse(payload);
      await withTransaction(database, (tx) => commentAdded(tx, { id: eventId, ...event }, emailEnabled));
    },
    "notifications.sprint-changed": async ({ eventId, payload }) => {
      const event = defs["notifications.sprint-changed"].parse(payload);
      await withTransaction(database, (tx) => sprintChanged(tx, { id: eventId, ...event }, emailEnabled));
    },
    "notifications.access-requested": async ({ eventId, payload }) => {
      const event = defs["notifications.access-requested"].parse(payload);
      await withTransaction(database, (tx) => accessRequested(tx, { id: eventId, ...event }, emailEnabled));
    },
    "notifications.restriction-removed": async ({ eventId, payload }) => {
      const event = defs["notifications.restriction-removed"].parse(payload);
      await withTransaction(database, (tx) => restrictionRemoved(tx, { id: eventId, ...event }, emailEnabled));
    },
    "notifications.bulk-changed": async ({ eventId, payload }) => {
      const event = defs["notifications.bulk-changed"].parse(payload);
      await withTransaction(database, (tx) => bulkChanged(tx, { id: eventId, ...event }, emailEnabled));
    },
  };
}

/**
 * Due date reminders (11.2, C2, D12): items due tomorrow in the organization's time zone, from
 * 08:00 there, not Done, each reminded once per due date. Their assignee and watchers who can view
 * them are told. 200 items per transaction. Returns how many items were reminded about.
 */
export async function remindDueItems(
  database: Database,
  options: { emailEnabled: boolean; now?: Date },
): Promise<number> {
  const now = options.now ?? new Date();
  const orgs = await database
    .select({ id: organizations.id, timeZone: organizations.timeZone })
    .from(organizations);
  let reminded = 0;
  for (const org of orgs) {
    const dueDate = dueDateToRemind(now, org.timeZone);
    if (!dueDate) continue;
    for (;;) {
      const done = await withTransaction(database, async (tx) => {
        const batch = await tx
          .select({ id: workItems.id, projectId: workItems.projectId, assignee: workItems.assigneeUserId })
          .from(workItems)
          .innerJoin(workflowStatuses, eq(workflowStatuses.id, workItems.statusId))
          .where(
            and(
              eq(workItems.organizationId, org.id),
              eq(workItems.dueDate, dueDate),
              ne(workflowStatuses.category, "done"),
              notExists(
                tx
                  .select({ id: itemDueReminders.id })
                  .from(itemDueReminders)
                  .where(and(eq(itemDueReminders.itemId, workItems.id), eq(itemDueReminders.dueDate, dueDate))),
              ),
            ),
          )
          .orderBy(asc(workItems.id))
          .limit(REMIND_BATCH);
        if (batch.length === 0) return true;
        const claimed = await tx
          .insert(itemDueReminders)
          .values(batch.map((item) => ({ organizationId: org.id, itemId: item.id, dueDate })))
          .onConflictDoNothing()
          .returning({ itemId: itemDueReminders.itemId });
        const mine = new Set(claimed.map((row) => row.itemId));
        const items = batch.filter((item) => mine.has(item.id));
        const watching = items.length
          ? await tx
              .select({ itemId: itemWatches.itemId, userId: itemWatches.userId })
              .from(itemWatches)
              .where(and(inArray(itemWatches.itemId, items.map((item) => item.id)), eq(itemWatches.state, "watching")))
          : [];
        for (const item of items) {
          const people = new Set<string>([
            ...(item.assignee ? [item.assignee] : []),
            ...watching.filter((watch) => watch.itemId === item.id).map((watch) => watch.userId),
          ]);
          for (const userId of [...people].sort()) {
            if (!(await mayView(tx, userId, item.id))) continue;
            await addNotification(
              tx,
              {
                organizationId: org.id,
                userId,
                kind: "due_soon",
                projectId: item.projectId,
                itemId: item.id,
                actorUserId: null,
                dueDate,
              },
              options.emailEnabled,
            );
          }
        }
        reminded += items.length;
        return batch.length < REMIND_BATCH;
      });
      if (done) break;
    }
  }
  return reminded;
}
