import { randomUUID } from "node:crypto";

import { and, eq, inArray, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { getDatabase } from "@/db";
import {
  auditEvents,
  itemWatches,
  notificationPreferences,
  notifications,
  organizations,
  outboxEvents,
  workflowStatuses,
  workflows,
  workItems,
} from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import { dispatchOutbox } from "@/infrastructure/outbox/dispatch-outbox";
import { addComment, deleteComment, editComment } from "@/modules/comments/comments";
import { createAnnouncementHandlers, remindDueItems } from "@/modules/notifications/announce";
import { createNotificationEmailHandlers } from "@/modules/notifications/notification-emails";
import { notificationEventDefinitions } from "@/modules/notifications/notification-events";
import { DEFAULT_EMAIL } from "@/modules/notifications/notification-kinds";
import { nextDay } from "@/modules/notifications/notification-rules";
import {
  countUnread,
  deleteOldNotifications,
  listNotifications,
  markAllRead,
  markNotificationRead,
  openNotification,
} from "@/modules/notifications/notifications";
import { getMyPreferences, setMyPreferences } from "@/modules/notifications/preferences";
import { getItemWatch, setItemWatch } from "@/modules/notifications/watching";
import { anonymizeUser, deactivateUser } from "@/modules/organization/users";
import { getSettings, updateSettings } from "@/modules/organization/settings";
import type { Actor } from "@/modules/permissions/authorize";
import { setItemRestriction } from "@/modules/work-items/restrictions";
import { updateItemField } from "@/modules/work-items/work-items";
import { transitionItem } from "@/workflows/transition-item";
import { completeSprint } from "@/workflows/complete-sprint";

import { actorFor, createUser } from "../../helpers/accounts";
import { createTestItem, paragraphDoc } from "../../helpers/items";
import { deliverNotices, storedNotices } from "../../helpers/notifications";
import { createProjectRow, createSbuRow, grantRole } from "../../helpers/projects";
import { runningSprint, sprintVersion } from "../../helpers/sprints";

// Notifications and watching (Phase 13, area 11).

const db = () => getDatabase();

async function person(options: { admin?: boolean; name?: string } = {}) {
  const user = await createUser(options);
  return { user, actor: await actorFor(user) };
}
type Person = Awaited<ReturnType<typeof person>>;

let lead: Person;
let ana: Person;
let ben: Person;
let cara: Person;
let dev: Person;
let stranger: Person;
let orgAdmin: Person;
let projectId: string;

beforeAll(async () => {
  lead = await person({ name: "Lea Lead" });
  ana = await person({ name: "Ana Ames" });
  ben = await person({ name: "Ben Bauer" });
  cara = await person({ name: "Cara Cole" });
  dev = await person({ name: "Dev Dunn" });
  stranger = await person({ name: "Stan Stranger" });
  orgAdmin = await person({ admin: true, name: "Org Admin" });
  const sbuId = (await createSbuRow([ana.user, ben.user, cara.user, dev.user], [lead.user])).id;
  projectId = (await createProjectRow(sbuId, lead.user)).id;
  await grantRole(projectId, { type: "user", id: lead.user.id }, "administrator");
  await grantRole(projectId, { type: "sbu", id: sbuId }, "member");
});

async function code(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
    return "ok";
  } catch (error) {
    if (error instanceof AppError) return error.code;
    throw error;
  }
}

const mentionDoc = (...ids: string[]) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "Hello " }, ...ids.map((id) => ({ type: "mention", attrs: { id } }))] }],
});

async function noticesAbout(who: Person, itemId: string) {
  return (await storedNotices(who.user.id)).filter((n) => n.itemId === itemId);
}

async function watchState(who: Person, itemId: string) {
  const [row] = await db()
    .select({ state: itemWatches.state })
    .from(itemWatches)
    .where(and(eq(itemWatches.userId, who.user.id), eq(itemWatches.itemId, itemId)));
  return row?.state ?? null;
}

async function save(actor: Actor, itemId: string, field: "priority" | "labels" | "description" | "assignee" | "dueDate", value: unknown) {
  const [row] = await db().select().from(workItems).where(eq(workItems.id, itemId));
  const shown = await (async () => {
    switch (field) {
      case "priority":
        return row.priorityId;
      case "assignee":
        return row.assigneeUserId;
      case "dueDate":
        return row.dueDate;
      case "description":
        return row.description;
      case "labels":
        return (await db().execute<{ label: string }>(sql`select label from work_item_labels where item_id = ${itemId} order by lower(label)`)).map((r) => r.label);
    }
  })();
  return updateItemField(db(), actor, { itemId, field, shown, value });
}

async function otherPriority(itemId: string): Promise<string> {
  const rows = await db().execute<{ id: string }>(
    sql`select p.id from priorities p join work_items i on i.organization_id = p.organization_id where i.id = ${itemId} and p.id <> i.priority_id order by p.rank limit 1`,
  );
  return rows[0].id;
}

async function statusNamed(name: string) {
  const [row] = await db()
    .select({ id: workflowStatuses.id })
    .from(workflowStatuses)
    .innerJoin(workflows, eq(workflows.id, workflowStatuses.workflowId))
    .where(and(eq(workflows.projectId, projectId), eq(workflowStatuses.name, name)));
  return row.id;
}

describe("watching (11.1, D1 to D5)", () => {
  it("watches automatically as reporter, assignee and commenter, and remembers unwatching", async () => {
    const { itemId } = await createTestItem(ana.actor, projectId, { assigneeUserId: ben.user.id });
    expect(await watchState(ana, itemId)).toBe("watching");
    expect(await watchState(ben, itemId)).toBe("watching");
    expect(await watchState(cara, itemId)).toBeNull();

    await setItemWatch(db(), cara.actor, { itemId, watching: false });
    await addComment(db(), cara.actor, { itemId, replyToId: null, body: paragraphDoc("Noted"), requestKey: randomUUID() });
    // Muted stays muted (D3).
    expect(await watchState(cara, itemId)).toBe("muted");
    await addComment(db(), dev.actor, { itemId, replyToId: null, body: paragraphDoc("Me too"), requestKey: randomUUID() });
    expect(await watchState(dev, itemId)).toBe("watching");
    // Being made assignee later watches too.
    await setItemWatch(db(), cara.actor, { itemId, watching: true });
    expect(await watchState(cara, itemId)).toBe("watching");

    const watch = await getItemWatch(db(), ana.actor, itemId);
    expect(watch.watching).toBe(true);
    expect(watch.watchers.map((w) => w.name)).toEqual(["Ana Ames", "Ben Bauer", "Cara Cole", "Dev Dunn"]);
  });

  it("follows the choice to stop watching automatically", async () => {
    await setMyPreferences(db(), dev.actor, { autoWatch: false, email: { ...DEFAULT_EMAIL } });
    const { itemId } = await createTestItem(dev.actor, projectId);
    expect(await watchState(dev, itemId)).toBeNull();
    await save(ana.actor, itemId, "assignee", dev.user.id);
    expect(await watchState(dev, itemId)).toBeNull();
    await setMyPreferences(db(), dev.actor, { autoWatch: true, email: { ...DEFAULT_EMAIL } });
  });

  it("lists only watchers who can view the item, and hides a hidden item's watch as a missing one", async () => {
    const { itemId } = await createTestItem(ana.actor, projectId);
    await setItemWatch(db(), ben.actor, { itemId, watching: true });
    await setItemRestriction(db(), ana.actor, { itemId, members: { userIds: [ana.user.id], groupIds: [] } });
    expect((await getItemWatch(db(), ana.actor, itemId)).watchers.map((w) => w.name)).toEqual(["Ana Ames"]);
    // Ben keeps the watch but can't see it (D1).
    expect(await watchState(ben, itemId)).toBe("watching");
    const missing = randomUUID();
    for (const actor of [ben.actor, stranger.actor, orgAdmin.actor]) {
      expect(await code(() => getItemWatch(db(), actor, itemId))).toBe("not_found");
      expect(await code(() => setItemWatch(db(), actor, { itemId, watching: true }))).toBe("not_found");
    }
    expect(await code(() => getItemWatch(db(), ben.actor, missing))).toBe("not_found");
    expect(await code(() => setItemWatch(db(), ben.actor, { itemId: missing, watching: true }))).toBe("not_found");
  });
});

describe("notices from changes (11.2, D7 to D11)", () => {
  it("tells the assignee, not the actor", async () => {
    const { itemId } = await createTestItem(ana.actor, projectId, { assigneeUserId: ben.user.id });
    await deliverNotices();
    expect((await noticesAbout(ben, itemId)).map((n) => n.kind)).toEqual(["assigned"]);
    expect(await noticesAbout(ana, itemId)).toEqual([]);
    await save(ana.actor, itemId, "assignee", cara.user.id);
    await deliverNotices();
    expect((await noticesAbout(cara, itemId)).map((n) => n.kind)).toEqual(["assigned"]);
    // Ben still watches, and hears of the change as a field change.
    expect((await noticesAbout(ben, itemId)).map((n) => [n.kind, n.fields])).toEqual([
      ["assigned", []],
      ["changed", ["assignee"]],
    ]);
  });

  it("groups one person's changes within 2 minutes, and starts again once read (11.4)", async () => {
    const { itemId } = await createTestItem(ana.actor, projectId);
    await setItemWatch(db(), cara.actor, { itemId, watching: true });
    await save(ben.actor, itemId, "priority", await otherPriority(itemId));
    await deliverNotices();
    await save(ben.actor, itemId, "labels", ["urgent"]);
    await transitionItem(db(), ben.actor, {
      itemId,
      shownStatusId: (await db().select().from(workItems).where(eq(workItems.id, itemId)))[0].statusId,
      toStatusId: await statusNamed("In progress"),
      resolutionId: null,
      requestKey: randomUUID(),
    });
    await deliverNotices();
    const grouped = await noticesAbout(cara, itemId);
    expect(grouped.map((n) => [n.kind, n.fields])).toEqual([["changed", ["priority", "labels", "status"]]]);
    // The reporter watches too; the actor hears nothing.
    expect((await noticesAbout(ana, itemId)).map((n) => n.kind)).toEqual(["changed"]);
    expect(await noticesAbout(ben, itemId)).toEqual([]);
    // Another person's change is its own notice.
    await save(dev.actor, itemId, "labels", ["urgent", "web"]);
    await deliverNotices();
    expect((await noticesAbout(cara, itemId)).length).toBe(2);

    await markNotificationRead(db(), cara.actor, grouped[0].id);
    await save(ben.actor, itemId, "labels", ["web"]);
    await deliverNotices();
    expect((await noticesAbout(cara, itemId)).length).toBe(3);

    // Past the window, a new notice.
    await db()
      .update(notifications)
      .set({ updatedAt: sql`now() - interval '3 minutes'` })
      .where(eq(notifications.userId, cara.user.id));
    await save(ben.actor, itemId, "labels", ["web", "x"]);
    await deliverNotices();
    expect((await noticesAbout(cara, itemId)).length).toBe(4);
  });

  it("tells only the newly mentioned, in descriptions and comments, who can view the item (D8)", async () => {
    const { itemId } = await createTestItem(ana.actor, projectId, { description: mentionDoc(ben.user.id, stranger.user.id) });
    await deliverNotices();
    expect((await noticesAbout(ben, itemId)).map((n) => [n.kind, n.commentId])).toEqual([["mentioned", null]]);
    expect(await noticesAbout(stranger, itemId)).toEqual([]);
    // Moving the same mention around tells nobody again.
    await save(ana.actor, itemId, "description", mentionDoc(ben.user.id));
    await deliverNotices();
    expect((await noticesAbout(ben, itemId)).length).toBe(1);
    await save(ana.actor, itemId, "description", mentionDoc(ben.user.id, cara.user.id));
    await deliverNotices();
    expect((await noticesAbout(cara, itemId)).map((n) => n.kind)).toEqual(["mentioned"]);

    const { commentId } = await addComment(db(), dev.actor, {
      itemId,
      replyToId: null,
      body: mentionDoc(lead.user.id),
      requestKey: randomUUID(),
    });
    await deliverNotices();
    // The lead is mentioned; Ana watches and hears of the comment; Ben and Cara don't watch.
    expect((await noticesAbout(lead, itemId)).map((n) => [n.kind, n.commentId])).toEqual([["mentioned", commentId]]);
    expect((await noticesAbout(ana, itemId)).map((n) => n.kind)).toContain("commented");
    // An edit tells only those it newly mentions.
    await editComment(db(), dev.actor, { commentId, version: 1, body: mentionDoc(lead.user.id, cara.user.id) });
    await deliverNotices();
    expect((await noticesAbout(cara, itemId)).map((n) => n.commentId)).toEqual([null, commentId]);
    expect((await noticesAbout(lead, itemId)).length).toBe(1);
    expect((await noticesAbout(ana, itemId)).filter((n) => n.kind === "commented").length).toBe(1);

    // A deleted comment takes its notices with it from the list (D15).
    const before = await listNotifications(db(), lead.actor, { unreadOnly: true });
    expect(before.notifications.some((n) => n.key && n.text.includes("mentioned you in a comment"))).toBe(true);
    await deleteComment(db(), dev.actor, { commentId });
    const after = await listNotifications(db(), lead.actor, { unreadOnly: true });
    expect(after.notifications.filter((n) => n.text.includes("mentioned you in a comment"))).toEqual([]);
  });

  it("makes no second notice from a repeated event (D24)", async () => {
    const { itemId } = await createTestItem(ana.actor, projectId, { assigneeUserId: ben.user.id });
    const [event] = await db()
      .select()
      .from(outboxEvents)
      .where(and(eq(outboxEvents.event, "notifications.item-changed"), sql`${outboxEvents.payload}->>'itemId' = ${itemId}`));
    const handler = createAnnouncementHandlers(db(), false)["notifications.item-changed"];
    const delivery = { eventId: event.id, organizationId: event.organizationId, payload: event.payload, signal: new AbortController().signal };
    await handler(delivery);
    await handler(delivery);
    expect((await noticesAbout(ben, itemId)).length).toBe(1);
  });

  it("sends nothing for a workflow's mass moves and sprint completion's items (C5)", async () => {
    const { itemId } = await createTestItem(ana.actor, projectId);
    const sprintId = await runningSprint(lead.actor, projectId, [itemId]);
    await deliverNotices();
    const before = (await noticesAbout(ana, itemId)).length;
    await completeSprint(db(), lead.actor, {
      sprintId,
      expectedVersion: await sprintVersion(sprintId),
      destination: { kind: "backlog" },
      requestKey: randomUUID(),
    });
    await deliverNotices();
    expect((await noticesAbout(ana, itemId)).length).toBe(before);
  });
});

describe("sprints (C1, D13)", () => {
  it("tells the sprint's assignees who can view their items, not its starter", async () => {
    const mine = await createTestItem(ana.actor, projectId, { assigneeUserId: ben.user.id });
    const theirs = await createTestItem(ana.actor, projectId, { assigneeUserId: lead.user.id });
    const sub = await createTestItem(ana.actor, projectId, { parentId: mine.itemId, assigneeUserId: cara.user.id });
    const sprintId = await runningSprint(lead.actor, projectId, [mine.itemId, theirs.itemId]);
    await deliverNotices();
    const sprintNotices = async (who: Person) =>
      (await storedNotices(who.user.id)).filter((n) => n.sprintId === sprintId).map((n) => n.kind);
    expect(await sprintNotices(ben)).toEqual(["sprint_started"]);
    expect(await sprintNotices(cara)).toEqual(["sprint_started"]);
    expect(await sprintNotices(lead)).toEqual([]);
    expect(await sprintNotices(dev)).toEqual([]);
    expect(sub.key).toBeTruthy();
    await completeSprint(db(), lead.actor, {
      sprintId,
      expectedVersion: await sprintVersion(sprintId),
      destination: { kind: "backlog" },
      requestKey: randomUUID(),
    });
    await deliverNotices();
    // Ben's item left the sprint as it completed, and Ben still hears of it.
    expect(await sprintNotices(ben)).toEqual(["sprint_started", "sprint_completed"]);
    const listed = await listNotifications(db(), ben.actor, { unreadOnly: true });
    expect(listed.notifications.some((n) => n.text.startsWith("Lea Lead completed Sprint in Project "))).toBe(true);
  });
});

describe("reading notices (D15 to D18)", () => {
  it("shows only the reader's own notices about what they can view, and the same for hidden and missing", async () => {
    const { itemId, key } = await createTestItem(ana.actor, projectId, { assigneeUserId: ben.user.id });
    await deliverNotices();
    const [notice] = await noticesAbout(ben, itemId);
    const listed = await listNotifications(db(), ben.actor, { unreadOnly: true });
    expect(listed.notifications.find((n) => n.id === notice.id)).toMatchObject({
      key,
      read: false,
      text: expect.stringMatching(/^Ana Ames assigned /),
    });
    const unread = await countUnread(db(), ben.actor);
    expect(unread).toBeGreaterThan(0);

    // Someone else's notice is missing, as an unknown one.
    for (const id of [notice.id, randomUUID(), "not an id"]) {
      expect(await code(() => openNotification(db(), cara.actor, id))).toBe("not_found");
      expect(await code(() => markNotificationRead(db(), cara.actor, id))).toBe("not_found");
    }

    // Restricted away from Ben: gone from list, count and open; back once Ben can see it again.
    await setItemRestriction(db(), ana.actor, { itemId, members: { userIds: [ana.user.id], groupIds: [] } });
    expect((await listNotifications(db(), ben.actor, { unreadOnly: false })).notifications.map((n) => n.id)).not.toContain(notice.id);
    expect(await countUnread(db(), ben.actor)).toBe(unread - 1);
    expect(await code(() => openNotification(db(), ben.actor, notice.id))).toBe("not_found");
    // Mark all read leaves it unread (D18).
    await markAllRead(db(), ben.actor);
    expect(await countUnread(db(), ben.actor)).toBe(0);
    await setItemRestriction(db(), ana.actor, { itemId, members: null });
    expect(await countUnread(db(), ben.actor)).toBe(1);
    expect(await openNotification(db(), ben.actor, notice.id)).toEqual({ path: `/items/${key}` });
    expect(await countUnread(db(), ben.actor)).toBe(0);

    // Without sign-in, nothing.
    expect(await code(() => countUnread(db(), null))).toBe("unauthenticated");
    expect(await code(() => listNotifications(db(), null, { unreadOnly: true }))).toBe("unauthenticated");
  });

  it("pages 50 at a time, and counts up to 100", async () => {
    const { itemId } = await createTestItem(ana.actor, projectId);
    const rows = Array.from({ length: 105 }, (_, i) => ({
      organizationId: ana.user.organizationId,
      userId: dev.user.id,
      kind: "assigned" as const,
      projectId,
      itemId,
      actorUserId: ana.user.id,
      updatedAt: new Date(Date.now() - i * 1000),
    }));
    await db().insert(notifications).values(rows);
    const first = await listNotifications(db(), dev.actor, { unreadOnly: true });
    expect(first.notifications).toHaveLength(50);
    expect(first.before).toBeDefined();
    const second = await listNotifications(db(), dev.actor, { unreadOnly: true, before: first.before });
    expect(second.notifications).toHaveLength(50);
    expect(new Set([...first.notifications, ...second.notifications].map((n) => n.id)).size).toBe(
      first.notifications.length + second.notifications.length,
    );
    expect(await countUnread(db(), dev.actor)).toBe(100);
    await markAllRead(db(), dev.actor);
  });
});

describe("access requests and removed restrictions (D14, C4)", () => {
  it("names a hidden item by key to an admin, and disappears once answered", async () => {
    const hidden = await createTestItem(ana.actor, projectId, { restriction: { userIds: [ana.user.id], groupIds: [] } });
    const { requestItemAccess, dismissAccessRequest, listProjectAccessRequests } = await import(
      "@/modules/work-items/access-requests"
    );
    await requestItemAccess(db(), ben.actor, { key: hidden.key, note: "Please" });
    await deliverNotices();
    const listed = await listNotifications(db(), lead.actor, { unreadOnly: true });
    const forLead = listed.notifications.find((n) => n.key === hidden.key)!;
    // The admin can't view it, so the key only (C4).
    expect(forLead.text.startsWith(`Ben Bauer asked for access to ${hidden.key} in Project `)).toBe(true);
    // The setter sees the summary.
    const forAna = (await listNotifications(db(), ana.actor, { unreadOnly: true })).notifications.find((n) => n.key === hidden.key)!;
    expect(forAna.text).toContain("Item ");
    const { path } = await openNotification(db(), lead.actor, forLead.id);
    expect(path).toMatch(/^\/projects\/[A-Z]+\/settings\/requests$/);
    const [request] = (await listProjectAccessRequests(db(), lead.actor, projectId)).filter((r) => r.itemId === hidden.itemId);
    await dismissAccessRequest(db(), lead.actor, request.id);
    expect((await listNotifications(db(), ana.actor, { unreadOnly: false })).notifications.map((n) => n.key)).not.toContain(hidden.key);
  });
});

describe("due date reminders (C2, D12)", () => {
  it("reminds the assignee and watchers once per due date, not for Done items", async () => {
    const now = new Date("2030-06-01T09:00:00Z");
    const tomorrow = nextDay("2030-06-01");
    const due = await createTestItem(ana.actor, projectId, { assigneeUserId: ben.user.id, dueDate: tomorrow });
    const done = await createTestItem(ana.actor, projectId, { assigneeUserId: ben.user.id, dueDate: tomorrow });
    await transitionItem(db(), ana.actor, {
      itemId: done.itemId,
      shownStatusId: (await db().select().from(workItems).where(eq(workItems.id, done.itemId)))[0].statusId,
      toStatusId: await statusNamed("Done"),
      resolutionId: null,
      requestKey: randomUUID(),
    });
    await setItemWatch(db(), cara.actor, { itemId: due.itemId, watching: true });
    // Before 08:00, nothing.
    expect(await remindDueItems(db(), { emailEnabled: false, now: new Date("2030-06-01T07:00:00Z") })).toBe(0);
    expect(await remindDueItems(db(), { emailEnabled: false, now })).toBeGreaterThanOrEqual(1);
    const kinds = async (who: Person, itemId: string) => (await noticesAbout(who, itemId)).filter((n) => n.kind === "due_soon");
    expect((await kinds(ben, due.itemId)).map((n) => n.dueDate)).toEqual([tomorrow]);
    expect((await kinds(cara, due.itemId)).length).toBe(1);
    expect((await kinds(ana, due.itemId)).length).toBe(1);
    expect(await kinds(ben, done.itemId)).toEqual([]);
    // Once per date.
    await remindDueItems(db(), { emailEnabled: false, now });
    expect((await kinds(ben, due.itemId)).length).toBe(1);
    // A new date reminds again.
    const later = nextDay(tomorrow);
    await db().update(workItems).set({ dueDate: later }).where(eq(workItems.id, due.itemId));
    await remindDueItems(db(), { emailEnabled: false, now: new Date("2030-06-02T09:00:00Z") });
    expect((await kinds(ben, due.itemId)).map((n) => n.dueDate)).toEqual([tomorrow, later]);
    expect((await listNotifications(db(), ben.actor, { unreadOnly: true })).notifications.map((n) => n.text)).toContain(
      `${due.key} ${(await db().select().from(workItems).where(eq(workItems.id, due.itemId)))[0].summary} is due tomorrow`,
    );
  });

  it("works in batches over many items", async () => {
    const now = new Date("2031-03-01T10:00:00Z");
    const tomorrow = "2031-03-02";
    const { itemId } = await createTestItem(ana.actor, projectId, { dueDate: tomorrow });
    const [item] = await db().select().from(workItems).where(eq(workItems.id, itemId));
    // 450 copies made directly, so three batches.
    const rows = Array.from({ length: 450 }, (_, i) => ({
      ...item,
      id: randomUUID(),
      number: 100_000 + i,
      rank: `${item.rank}${String(i).padStart(4, "0")}`,
    }));
    await db().insert(workItems).values(rows);
    expect(await remindDueItems(db(), { emailEnabled: false, now })).toBe(451);
    expect(await remindDueItems(db(), { emailEnabled: false, now })).toBe(0);
    // The reporter isn't a watcher of the copies, so only the original's reporter is told.
    expect((await storedNotices(ana.user.id)).filter((n) => n.dueDate === tomorrow).length).toBe(1);
  });

  it("uses the organization's time zone, set by an admin and audited (D25)", async () => {
    const settings = await getSettings(db(), orgAdmin.actor);
    expect(settings.timeZone).toBe("UTC");
    const base = { name: settings.name, requireTwoStep: settings.requireTwoStep };
    expect(
      await code(() => updateSettings(db(), orgAdmin.actor, { ...base, timeZone: "Mars/Base", expectedVersion: settings.version })),
    ).toBe("validation_failed");
    await updateSettings(db(), orgAdmin.actor, { ...base, timeZone: "Pacific/Auckland", expectedVersion: settings.version });
    const [audit] = await db()
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.event, "organization.time-zone-changed"));
    expect(audit.details).toEqual({ from: "UTC", to: "Pacific/Auckland" });
    expect(await code(() => updateSettings(db(), ana.actor, { ...base, timeZone: "UTC", expectedVersion: settings.version + 1 }))).toBe("forbidden");
    // 20:00 UTC on 1 May is 08:00 on 2 May in Auckland: items due on 3 May are reminded.
    const { itemId } = await createTestItem(ana.actor, projectId, { assigneeUserId: dev.user.id, dueDate: "2032-05-03" });
    expect(await remindDueItems(db(), { emailEnabled: false, now: new Date("2032-05-01T19:00:00Z") })).toBe(0);
    await remindDueItems(db(), { emailEnabled: false, now: new Date("2032-05-01T20:00:00Z") });
    expect((await noticesAbout(dev, itemId)).map((n) => n.kind)).toContain("due_soon");
    await db().update(organizations).set({ timeZone: "UTC" });
  });
});

describe("email (11.3, D20 to D22)", () => {
  type Sent = { to: string; subject: string; text: string };

  async function sendDue(sent: Sent[]) {
    const handlers = createNotificationEmailHandlers(db(), async (message) => void sent.push(message));
    // Grouped notices wait 2 minutes; make every waiting one due now.
    await db()
      .update(notifications)
      .set({ emailDueAt: sql`clock_timestamp() - interval '1 second'` })
      .where(sql`${notifications.emailDueAt} is not null`);
    await db()
      .update(outboxEvents)
      .set({ availableAt: sql`clock_timestamp() - interval '1 second'` })
      .where(and(eq(outboxEvents.event, "notifications.email-due"), eq(outboxEvents.status, "pending")));
    while ((await dispatchOutbox(db(), notificationEventDefinitions, handlers, { events: ["notifications.email-due"], limit: 200 })) > 0) {
      // Until none are left.
    }
  }

  it("emails by the person's choices, without content, and not once read or late", async () => {
    // Notices left by earlier tests are made without email, and any queued ones sent.
    await deliverNotices();
    await sendDue([]);
    const secret = `Secret words ${randomUUID()}`;
    const { itemId, key } = await createTestItem(ana.actor, projectId, {
      assigneeUserId: ben.user.id,
      description: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: secret }, { type: "mention", attrs: { id: cara.user.id } }] }] },
    });
    await addComment(db(), ana.actor, { itemId, replyToId: null, body: paragraphDoc(secret), requestKey: randomUUID() });
    await save(ana.actor, itemId, "priority", await otherPriority(itemId));
    await setMyPreferences(db(), cara.actor, { autoWatch: true, email: { ...DEFAULT_EMAIL, mentioned: false } });
    await deliverNotices({ emailEnabled: true });
    const sent: Sent[] = [];
    await sendDue(sent);
    const toBen = sent.filter((m) => m.to === ben.user.email);
    // Assigned and commented by default; the priority change is a field change, off by default.
    expect(toBen.some((m) => m.subject.startsWith(`Ana Ames assigned ${key} `))).toBe(true);
    expect(toBen.some((m) => m.subject.startsWith("Ana Ames commented on "))).toBe(true);
    expect(toBen.some((m) => m.subject.includes("changed"))).toBe(false);
    expect(sent.filter((m) => m.to === cara.user.email)).toEqual([]);
    for (const message of sent) {
      expect(message.text).not.toContain(secret);
      expect(message.subject).not.toContain(secret);
      expect(message.text).toContain("/account/notifications");
    }
    // Nothing is sent twice.
    const again: Sent[] = [];
    await sendDue(again);
    expect(again).toEqual([]);
    // The outbox holds IDs only.
    const payloads = await db().select({ payload: outboxEvents.payload }).from(outboxEvents);
    expect(JSON.stringify(payloads)).not.toContain(secret);

    // Read first: no email. Late: no email.
    await save(dev.actor, itemId, "assignee", lead.user.id);
    await deliverNotices({ emailEnabled: true });
    const [toLead] = (await noticesAbout(lead, itemId)).filter((n) => n.kind === "assigned");
    await markNotificationRead(db(), lead.actor, toLead.id);
    await save(dev.actor, itemId, "assignee", ana.user.id);
    await deliverNotices({ emailEnabled: true });
    const [toAna] = (await noticesAbout(ana, itemId)).filter((n) => n.kind === "assigned");
    await db()
      .update(notifications)
      .set({ emailDueAt: sql`clock_timestamp() - interval '25 hours'` })
      .where(eq(notifications.id, toAna.id));
    const late: Sent[] = [];
    const handlers = createNotificationEmailHandlers(db(), async (message) => void late.push(message));
    await db()
      .update(outboxEvents)
      .set({ availableAt: sql`clock_timestamp() - interval '1 second'` })
      .where(and(eq(outboxEvents.event, "notifications.email-due"), eq(outboxEvents.status, "pending")));
    while ((await dispatchOutbox(db(), notificationEventDefinitions, handlers, { events: ["notifications.email-due"], limit: 200 })) > 0) {
      // Until none are left.
    }
    expect(late.filter((m) => m.to === lead.user.email || m.to === ana.user.email)).toEqual([]);
  });

  it("queues nothing while email is off", async () => {
    const { itemId } = await createTestItem(ana.actor, projectId, { assigneeUserId: ben.user.id });
    await deliverNotices({ emailEnabled: false });
    const [notice] = await noticesAbout(ben, itemId);
    expect(notice.emailDueAt).toBeNull();
  });

  it("keeps choices per person, with defaults until set", async () => {
    expect(await getMyPreferences(db(), stranger.actor)).toEqual({ autoWatch: true, email: DEFAULT_EMAIL });
    await setMyPreferences(db(), stranger.actor, { autoWatch: false, email: { ...DEFAULT_EMAIL, fields: true } });
    expect((await getMyPreferences(db(), stranger.actor)).email.fields).toBe(true);
    await expect(
      setMyPreferences(db(), stranger.actor, { autoWatch: true, email: { assigned: true } } as never),
    ).rejects.toThrow();
    expect(await code(() => getMyPreferences(db(), null))).toBe("unauthenticated");
  });
});

describe("retention and anonymizing (D19)", () => {
  it("deletes notices after 90 days, and a person's notices, watches and choices when anonymized", async () => {
    const leaver = await person({ name: "Lee Leaver" });
    const { itemId } = await createTestItem(ana.actor, projectId);
    await db().insert(notifications).values({
      organizationId: ana.user.organizationId,
      userId: leaver.user.id,
      kind: "assigned",
      projectId,
      itemId,
      actorUserId: ana.user.id,
      updatedAt: sql`now() - interval '91 days'`,
    });
    await db().insert(notifications).values({
      organizationId: ana.user.organizationId,
      userId: leaver.user.id,
      kind: "assigned",
      projectId,
      itemId,
      actorUserId: ana.user.id,
    });
    await deleteOldNotifications(db());
    expect((await storedNotices(leaver.user.id)).length).toBe(1);

    await db().insert(itemWatches).values({ organizationId: ana.user.organizationId, userId: leaver.user.id, itemId, state: "watching" });
    await db().insert(notificationPreferences).values({ organizationId: ana.user.organizationId, userId: leaver.user.id });
    await deactivateUser(db(), orgAdmin.actor, leaver.user.id);
    await anonymizeUser(db(), orgAdmin.actor, leaver.user.id);
    expect(await storedNotices(leaver.user.id)).toEqual([]);
    expect(await db().select().from(itemWatches).where(eq(itemWatches.userId, leaver.user.id))).toEqual([]);
    expect(
      await db().select().from(notificationPreferences).where(inArray(notificationPreferences.userId, [leaver.user.id])),
    ).toEqual([]);
  });
});
