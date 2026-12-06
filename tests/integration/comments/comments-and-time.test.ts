import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

import { and, count, eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { getEnv } from "@/config/env";
import { getDatabase } from "@/db";
import {
  auditEvents,
  commentReactions,
  itemAttachments,
  itemComments,
  itemWorkLogs,
  outboxEvents,
  projects,
  workItemHistory,
  workItems,
} from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import { MAX_COMMENTS_PER_ITEM, MAX_EMOJI_PER_COMMENT, MAX_REPLIES_PER_THREAD } from "@/modules/comments/comment-rules";
import {
  addComment,
  deleteComment,
  editComment,
  findCommentPeople,
  listComments,
  setReaction,
} from "@/modules/comments/comments";
import { LiveHub, type LiveStream } from "@/modules/live-updates/live-hub";
import type { LiveMessage } from "@/modules/live-updates/live-rules";
import type { Actor } from "@/modules/permissions/authorize";
import {
  correctWorkLog,
  listWorkLogs,
  logWork,
  setOriginalEstimate,
  setRemainingTime,
} from "@/modules/time-tracking/work-logs";
import { getItem, listItemHistory, updateItemField } from "@/modules/work-items/work-items";

import { actorFor, auditOf, createUser } from "../../helpers/accounts";
import { attachmentRow } from "../../helpers/files";
import { createTestItem, paragraphDoc } from "../../helpers/items";
import { createProjectRow, createSbuRow, grantRole } from "../../helpers/projects";

// Comments, reactions, activity and time tracking (Phase 12, area 9).

const db = () => getDatabase();

async function person(options: { admin?: boolean; name?: string } = {}) {
  const user = await createUser(options);
  return { user, actor: await actorFor(user) };
}
type Person = Awaited<ReturnType<typeof person>>;

let projectAdmin: Person;
let member: Person;
let other: Person;
let viewer: Person;
let stranger: Person;
let projectId: string;

beforeAll(async () => {
  projectAdmin = await person({ name: "Ada Admin" });
  member = await person({ name: "Mira Member" });
  other = await person({ name: "Otto Other" });
  viewer = await person({ name: "Vera Viewer" });
  stranger = await person({ name: "Stan Stranger" });
  const sbuId = (await createSbuRow([member.user, other.user], [projectAdmin.user])).id;
  projectId = (await createProjectRow(sbuId, projectAdmin.user)).id;
  await grantRole(projectId, { type: "user", id: projectAdmin.user.id }, "administrator");
  await grantRole(projectId, { type: "sbu", id: sbuId }, "member");
  await grantRole(projectId, { type: "user", id: viewer.user.id }, "viewer");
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

const newItem = async (overrides = {}) => (await createTestItem(member.actor, projectId, overrides)).itemId;
const itemRow = async (itemId: string) => (await db().select().from(workItems).where(eq(workItems.id, itemId)))[0];
const comment = (actor: Actor, itemId: string, text: string, replyToId: string | null = null) =>
  addComment(db(), actor, { itemId, replyToId, body: paragraphDoc(text), requestKey: randomUUID() });
const log = (actor: Actor, itemId: string, minutes: number, remaining: Parameters<typeof logWork>[2]["remaining"] = { kind: "leave" }) =>
  logWork(db(), actor, { itemId, workDate: "2026-12-01", minutes, note: "", remaining, requestKey: randomUUID() });
const textOf = (body: unknown) => JSON.stringify(body);

describe("comments (9.1, 9.2, D1 to D5, D9)", () => {
  it("adds comments and replies, with a reply to a reply in the same thread", async () => {
    const itemId = await newItem();
    const top = await comment(member.actor, itemId, "First");
    const reply = await comment(other.actor, itemId, "Answer", top.commentId);
    const nested = await comment(member.actor, itemId, "Back to you", reply.commentId);
    const listing = await listComments(db(), viewer.actor, { itemId });
    expect(listing.threads).toHaveLength(1);
    expect(listing.threads[0].id).toBe(top.commentId);
    expect(listing.threads[0].replies.map((r) => r.id)).toEqual([reply.commentId, nested.commentId]);
    expect(listing.threads[0].author.name).toBe("Mira Member");
    expect(listing.mayComment).toBe(false);
    // A reply to a comment of another item is not found.
    const otherItem = await newItem();
    expect(await code(() => comment(member.actor, otherItem, "x", top.commentId))).toBe("not_found");
  });

  it("orders threads newest or oldest first, and pages them", async () => {
    const itemId = await newItem();
    const ids: string[] = [];
    for (let made = 0; made < 22; made += 1) ids.push((await comment(member.actor, itemId, `C${made}`)).commentId);
    const newest = await listComments(db(), member.actor, { itemId });
    expect(newest.total).toBe(22);
    expect(newest.threads).toHaveLength(20);
    expect(newest.threads[0].id).toBe(ids[21]);
    const oldest = await listComments(db(), member.actor, { itemId, order: "oldest", limit: 40 });
    expect(oldest.threads.map((t) => t.id)).toEqual(ids);
  });

  it("makes a retried add safe with its key, and refuses empty or oversized text", async () => {
    const itemId = await newItem();
    const requestKey = randomUUID();
    const input = { itemId, replyToId: null, body: paragraphDoc("Once"), requestKey };
    const first = await addComment(db(), member.actor, input);
    const again = await addComment(db(), member.actor, input);
    expect(again.commentId).toBe(first.commentId);
    expect(await code(() => addComment(db(), member.actor, { ...input, body: paragraphDoc("Other") }))).toBe("conflict");
    expect(
      await code(() =>
        addComment(db(), member.actor, { ...input, requestKey: randomUUID(), body: { type: "doc", content: [] } }),
      ),
    ).toBe("validation_failed");
    expect(
      await code(() =>
        addComment(db(), member.actor, { ...input, requestKey: randomUUID(), body: paragraphDoc("x".repeat(70_000)) }),
      ),
    ).toBe("validation_failed");
    expect((await listComments(db(), member.actor, { itemId })).total).toBe(1);
  });

  it("needs comment permission: a viewer reads but can't comment, a stranger finds nothing", async () => {
    const itemId = await newItem();
    expect(await code(() => comment(viewer.actor, itemId, "Hi"))).toBe("forbidden");
    expect(await code(() => comment(stranger.actor, itemId, "Hi"))).toBe("not_found");
    expect(await code(() => listComments(db(), stranger.actor, { itemId }))).toBe("not_found");
  });

  it("lets the author edit, marked edited, and refuses a stale edit with the current text", async () => {
    const itemId = await newItem();
    const { commentId } = await comment(member.actor, itemId, "Draft");
    const before = (await itemRow(itemId)).version;
    expect(await editComment(db(), member.actor, { commentId, version: 1, body: paragraphDoc("Final") })).toEqual({
      outcome: "saved",
    });
    const stale = await editComment(db(), member.actor, { commentId, version: 1, body: paragraphDoc("Late") });
    expect(stale).toMatchObject({ outcome: "conflict", version: 2 });
    expect(textOf(stale.outcome === "conflict" && stale.current)).toContain("Final");
    const [shown] = (await listComments(db(), member.actor, { itemId })).threads;
    expect(shown.editedAt).not.toBeNull();
    expect(textOf(shown.body)).toContain("Final");
    // Comments don't raise the item's version (D12).
    expect((await itemRow(itemId)).version).toBe(before);
    expect(await code(() => editComment(db(), other.actor, { commentId, version: 2, body: paragraphDoc("Mine") }))).toBe(
      "forbidden",
    );
    expect(
      await code(() => editComment(db(), projectAdmin.actor, { commentId, version: 2, body: paragraphDoc("Admin") })),
    ).toBe("forbidden");
  });

  it("deletes the author's own: the text goes, replies stay, and one with no replies disappears", async () => {
    const itemId = await newItem();
    const top = await comment(member.actor, itemId, "Top secret words");
    const reply = await comment(other.actor, itemId, "Reply", top.commentId);
    const lone = await comment(member.actor, itemId, "Alone");
    await setReaction(db(), other.actor, { commentId: top.commentId, emoji: "👍", on: true });
    await deleteComment(db(), member.actor, { commentId: top.commentId });
    await deleteComment(db(), member.actor, { commentId: lone.commentId });
    const listing = await listComments(db(), member.actor, { itemId });
    expect(listing.total).toBe(1);
    expect(listing.threads[0]).toMatchObject({ id: top.commentId, body: null, mayEdit: false, mayDelete: false, reactions: [] });
    expect(listing.threads[0].replies.map((r) => r.id)).toEqual([reply.commentId]);
    const [row] = await db().select().from(itemComments).where(eq(itemComments.id, top.commentId));
    expect(row.body).toBeNull();
    expect(row.deletedByUserId).toBe(member.user.id);
    expect(await db().select().from(commentReactions).where(eq(commentReactions.commentId, top.commentId))).toEqual([]);
    // Deleting the last reply hides the thread.
    await deleteComment(db(), other.actor, { commentId: reply.commentId });
    expect((await listComments(db(), member.actor, { itemId })).total).toBe(0);
    // A deleted comment is not found, as a missing one.
    expect(await code(() => deleteComment(db(), member.actor, { commentId: top.commentId }))).toBe("not_found");
    expect(await code(() => deleteComment(db(), member.actor, { commentId: randomUUID() }))).toBe("not_found");
    // Own deletions aren't audited.
    expect(await auditOf(lone.commentId)).toEqual([]);
  });

  it("lets a project admin delete anyone's, audited with IDs only", async () => {
    const itemId = await newItem();
    const { commentId } = await comment(member.actor, itemId, "Words never audited");
    expect(await code(() => deleteComment(db(), other.actor, { commentId }))).toBe("forbidden");
    await deleteComment(db(), projectAdmin.actor, { commentId });
    expect(await auditOf(commentId)).toEqual(["comments.deleted-by-admin"]);
    const [row] = await db().select().from(auditEvents).where(eq(auditEvents.targetId, commentId));
    expect(row.details).toEqual({ itemId, authorUserId: member.user.id });
    expect(row.actorUserId).toBe(projectAdmin.user.id);
    expect(JSON.stringify(row)).not.toContain("Words never audited");
  });

  it("limits comments per item and replies per thread (D8)", async () => {
    const itemId = await newItem();
    const top = await comment(member.actor, itemId, "Top");
    const filler = (threadId: string | null, made: number) =>
      Array.from({ length: made }, () => ({
        organizationId: member.user.organizationId,
        projectId,
        itemId,
        threadId,
        authorUserId: member.user.id,
        body: paragraphDoc("x"),
        bodySchema: 2,
      }));
    await db().insert(itemComments).values(filler(top.commentId, MAX_REPLIES_PER_THREAD - 1));
    expect(await code(() => comment(member.actor, itemId, "Last reply", top.commentId))).toBe("ok");
    expect(await code(() => comment(member.actor, itemId, "One too many", top.commentId))).toBe("validation_failed");
    await db().insert(itemComments).values(filler(null, MAX_COMMENTS_PER_ITEM - MAX_REPLIES_PER_THREAD - 1));
    expect(await code(() => comment(member.actor, itemId, "Over"))).toBe("validation_failed");
  });

  it("moves the item's updated time and tells nobody the text (D12, D21)", async () => {
    const itemId = await newItem();
    const before = (await itemRow(itemId)).updatedAt;
    await delay(5);
    await comment(member.actor, itemId, "Never in history or outbox");
    expect((await itemRow(itemId)).updatedAt.getTime()).toBeGreaterThan(before.getTime());
    const history = await db().select().from(workItemHistory).where(eq(workItemHistory.itemId, itemId));
    expect(JSON.stringify(history)).not.toContain("Never in history");
    const outbox = await db().select().from(outboxEvents);
    expect(JSON.stringify(outbox)).not.toContain("Never in history");
  });
});

describe("images and mentions in comments (D1, D6)", () => {
  const withImage = (attachmentId: string) => ({
    type: "doc",
    content: [...paragraphDoc("Look").content, { type: "image", attrs: { attachmentId, alt: null, width: null } }],
  });

  it("keeps the item's own images, copies a visible item's, and leaves out a hidden one's", async () => {
    const itemId = await newItem();
    const own = await attachmentRow(member.user, itemId);
    const visibleItem = await newItem();
    const visible = await attachmentRow(member.user, visibleItem);
    const hiddenItem = (
      await createTestItem(other.actor, projectId, { restriction: { userIds: [other.user.id], groupIds: [] } })
    ).itemId;
    const hidden = await attachmentRow(other.user, hiddenItem);
    const kept = await addComment(db(), member.actor, { itemId, replyToId: null, body: withImage(own), requestKey: randomUUID() });
    expect(kept.imagesLeftOut).toBeUndefined();
    await addComment(db(), member.actor, { itemId, replyToId: null, body: withImage(visible), requestKey: randomUUID() });
    const left = await addComment(db(), member.actor, {
      itemId,
      replyToId: null,
      body: withImage(hidden),
      requestKey: randomUUID(),
    });
    expect(left.imagesLeftOut).toBe(1);
    const bodies = (await listComments(db(), member.actor, { itemId, order: "oldest" })).threads.map((t) => textOf(t.body));
    expect(bodies[0]).toContain(own);
    expect(bodies[1]).not.toContain(visible);
    expect(bodies[1]).toContain('"image"');
    expect(bodies[2]).not.toContain('"image"');
    const onItem = await db().select().from(itemAttachments).where(eq(itemAttachments.itemId, itemId));
    expect(onItem).toHaveLength(2);
    // The item read lists comments' images, so removing one warns (Phase 11 D23).
    const item = await getItem(db(), member.actor, { id: itemId });
    expect(textOf(item.commentImages)).toContain(own);
  });

  it("needs attach files to bring an image from another item", async () => {
    const itemId = await newItem();
    const visible = await attachmentRow(member.user, await newItem());
    // The viewer may comment here once given it; they still can't attach files.
    await db().execute(sql`insert into project_role_permissions (project_id, role, permission) values (${projectId}, 'viewer', 'items.comment') on conflict do nothing`);
    try {
      const result = await addComment(db(), viewer.actor, {
        itemId,
        replyToId: null,
        body: withImage(visible),
        requestKey: randomUUID(),
      });
      expect(result.imagesLeftOut).toBe(1);
    } finally {
      await db().execute(sql`delete from project_role_permissions where project_id = ${projectId} and role = 'viewer'`);
    }
  });

  it("offers only people who can view the item to mention, and shows mentions by name", async () => {
    const open = await newItem();
    const names = async (itemId: string) =>
      (await findCommentPeople(db(), member.actor, { itemId, query: "er" })).map((p) => p.name);
    expect(await names(open)).toEqual(expect.arrayContaining(["Mira Member", "Otto Other", "Vera Viewer"]));
    expect(await names(open)).not.toContain("Stan Stranger");
    const restricted = await newItem({ restriction: { userIds: [member.user.id], groupIds: [] } });
    expect(await names(restricted)).toEqual(["Mira Member"]);
    expect(await code(() => findCommentPeople(db(), viewer.actor, { itemId: open, query: "er" }))).toBe("forbidden");
    expect(await findCommentPeople(db(), member.actor, { itemId: open, query: "e" })).toEqual([]);

    const body = {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "mention", attrs: { id: other.user.id } }] }],
    };
    await addComment(db(), member.actor, { itemId: open, replyToId: null, body, requestKey: randomUUID() });
    const listing = await listComments(db(), viewer.actor, { itemId: open });
    expect(listing.mentionNames).toEqual({ [other.user.id]: "Otto Other" });
  });
});

describe("reactions (D7)", () => {
  it("adds, repeats and removes a person's own reaction, with names", async () => {
    const itemId = await newItem();
    const { commentId } = await comment(member.actor, itemId, "React to me");
    await setReaction(db(), member.actor, { commentId, emoji: "🎉", on: true });
    await setReaction(db(), member.actor, { commentId, emoji: "🎉", on: true });
    await setReaction(db(), other.actor, { commentId, emoji: "🎉", on: true });
    const shown = async (actor: Actor) => (await listComments(db(), actor, { itemId })).threads[0].reactions;
    expect(await shown(member.actor)).toEqual([{ emoji: "🎉", count: 2, names: ["Mira Member", "Otto Other"], mine: true }]);
    expect((await shown(viewer.actor))[0].mine).toBe(false);
    await setReaction(db(), member.actor, { commentId, emoji: "🎉", on: false });
    await setReaction(db(), member.actor, { commentId, emoji: "🎉", on: false });
    expect(await shown(member.actor)).toEqual([{ emoji: "🎉", count: 1, names: ["Otto Other"], mine: false }]);
    expect(await code(() => setReaction(db(), viewer.actor, { commentId, emoji: "👍", on: true }))).toBe("forbidden");
    expect(await code(() => setReaction(db(), stranger.actor, { commentId, emoji: "👍", on: true }))).toBe("not_found");
    expect(await code(() => setReaction(db(), member.actor, { commentId, emoji: "zz", on: true }))).toBe(
      "validation_failed",
    );
  });

  it("allows at most 20 different emoji on a comment", async () => {
    const itemId = await newItem();
    const { commentId } = await comment(member.actor, itemId, "Popular");
    const emoji = ["😀", "😁", "😂", "🤣", "😃", "😄", "😅", "😆", "😉", "😊", "😋", "😎", "😍", "😘", "🥰", "😗", "😙", "😚", "🙂", "🤗", "🤩"];
    for (const value of emoji.slice(0, MAX_EMOJI_PER_COMMENT)) {
      await setReaction(db(), member.actor, { commentId, emoji: value, on: true });
    }
    expect(await code(() => setReaction(db(), member.actor, { commentId, emoji: emoji[20], on: true }))).toBe(
      "validation_failed",
    );
    // One already there can still be added by someone else.
    expect(await code(() => setReaction(db(), other.actor, { commentId, emoji: emoji[0], on: true }))).toBe("ok");
  });
});

describe("work logs and remaining time (9.5, C4, D14 to D17)", () => {
  it("logs time and reduces, sets or leaves the remaining time, with history", async () => {
    const itemId = await newItem();
    await log(member.actor, itemId, 60, { kind: "reduce" });
    // Empty stays empty when reduced.
    expect((await itemRow(itemId)).remainingMinutes).toBeNull();
    const v1 = (await itemRow(itemId)).version;
    await log(member.actor, itemId, 30, { kind: "set", minutes: 300 });
    expect((await itemRow(itemId)).remainingMinutes).toBe(300);
    expect((await itemRow(itemId)).version).toBe(v1 + 1);
    await log(member.actor, itemId, 120, { kind: "reduce" });
    expect((await itemRow(itemId)).remainingMinutes).toBe(180);
    const v2 = (await itemRow(itemId)).version;
    await log(member.actor, itemId, 15, { kind: "leave" });
    expect((await itemRow(itemId)).version).toBe(v2);
    const history = (await listItemHistory(db(), viewer.actor, itemId)).filter((row) => row.field === "time-remaining");
    expect(history.map((row) => [row.from, row.to])).toEqual([
      ["5h", "3h"],
      [null, "5h"],
    ]);
    const item = await getItem(db(), viewer.actor, { id: itemId });
    expect(item.time).toMatchObject({ spent: 225, remaining: 180, storedRemaining: 180, mayLog: false });
    const logs = await listWorkLogs(db(), viewer.actor, itemId);
    expect(logs.map((l) => l.minutes)).toEqual([15, 120, 30, 60]);
    expect(logs.every((l) => !l.mayCorrect)).toBe(true);
  });

  it("refuses bad days, notes and durations, and needs log work", async () => {
    const itemId = await newItem();
    const bad = (overrides: object) =>
      code(() =>
        logWork(db(), member.actor, {
          itemId,
          workDate: "2026-12-01",
          minutes: 30,
          note: "",
          remaining: { kind: "leave" },
          requestKey: randomUUID(),
          ...overrides,
        }),
      );
    expect(await bad({ workDate: "2999-01-01" })).toBe("validation_failed");
    expect(await bad({ workDate: "1999-12-31" })).toBe("validation_failed");
    expect(await bad({ note: "x".repeat(1001) })).toBe("validation_failed");
    await expect(bad({ minutes: 0 })).rejects.toThrow();
    expect(await code(() => log(viewer.actor, itemId, 30))).toBe("forbidden");
    expect(await code(() => log(stranger.actor, itemId, 30))).toBe("not_found");
  });

  it("makes a retried log safe with its key", async () => {
    const itemId = await newItem();
    const input = {
      itemId,
      workDate: "2026-12-01",
      minutes: 45,
      note: "Pairing",
      remaining: { kind: "leave" as const },
      requestKey: randomUUID(),
    };
    const first = await logWork(db(), member.actor, input);
    expect(await logWork(db(), member.actor, input)).toEqual(first);
    expect((await getItem(db(), member.actor, { id: itemId })).time.spent).toBe(45);
  });

  it("corrects and removes logs with new rows, keeping the originals, and audits an admin's", async () => {
    const itemId = await newItem();
    const { logId } = await log(member.actor, itemId, 120);
    const corrected = await correctWorkLog(db(), member.actor, {
      logId,
      replacement: { workDate: "2026-11-30", minutes: 90, note: "Fixed" },
    });
    expect((await getItem(db(), member.actor, { id: itemId })).time.spent).toBe(90);
    // A log is replaced once.
    expect(await code(() => correctWorkLog(db(), member.actor, { logId, replacement: null }))).toBe("not_found");
    // Someone else's needs an admin.
    expect(await code(() => correctWorkLog(db(), other.actor, { logId: corrected.logId, replacement: null }))).toBe(
      "forbidden",
    );
    const removal = await correctWorkLog(db(), projectAdmin.actor, { logId: corrected.logId, replacement: null });
    expect((await getItem(db(), member.actor, { id: itemId })).time.spent).toBe(0);
    expect(await code(() => correctWorkLog(db(), member.actor, { logId: removal.logId, replacement: null }))).toBe(
      "not_found",
    );
    expect(await auditOf(corrected.logId)).toEqual(["time-tracking.log-corrected-by-admin"]);
    expect(await auditOf(logId)).toEqual([]);
    const rows = await listWorkLogs(db(), member.actor, itemId);
    expect(rows.map((row) => [row.kind, row.replacedBy?.kind ?? null, row.mayCorrect])).toEqual([
      ["removal", null, false],
      ["correction", "removal", false],
      ["log", "correction", false],
    ]);
    expect(rows[0].writtenBy?.name).toBe("Ada Admin");
    expect(rows[0].person.name).toBe("Mira Member");
  });

  it("can't be changed or removed by the runtime role", async () => {
    const itemId = await newItem();
    await log(member.actor, itemId, 30);
    for (const statement of [
      sql`update item_work_logs set minutes = 1`,
      sql`delete from item_work_logs`,
      sql`truncate item_work_logs`,
    ]) {
      await expect(db().execute(statement)).rejects.toThrow();
    }
    const [{ rows }] = await db().select({ rows: count() }).from(itemWorkLogs);
    expect(rows).toBeGreaterThan(0);
  });

  it("sets and empties the remaining time, refusing a stale value", async () => {
    const itemId = await newItem();
    expect(await setRemainingTime(db(), member.actor, { itemId, shown: null, minutes: 90 })).toEqual({ outcome: "saved" });
    expect(await setRemainingTime(db(), member.actor, { itemId, shown: null, minutes: 30 })).toEqual({
      outcome: "conflict",
      current: 90,
    });
    expect(await setRemainingTime(db(), member.actor, { itemId, shown: 90, minutes: null })).toEqual({ outcome: "saved" });
    expect((await itemRow(itemId)).remainingMinutes).toBeNull();
    expect(await code(() => setRemainingTime(db(), viewer.actor, { itemId, shown: null, minutes: 5 }))).toBe("forbidden");
    expect(await code(() => setRemainingTime(db(), member.actor, { itemId, shown: null, minutes: 60_000 }))).toBe(
      "validation_failed",
    );
  });
});

describe("the original estimate (C2, D18)", () => {
  it("uses the estimate in an hours project and its own field in a points project, keeping both", async () => {
    const itemId = await newItem();
    // Points (the default): its own original estimate, with history.
    await setOriginalEstimate(db(), member.actor, { itemId, shown: null, minutes: 480 });
    await updateItemField(db(), member.actor, { itemId, field: "estimate", shown: null, value: 3 });
    await log(member.actor, itemId, 120);
    let time = (await getItem(db(), member.actor, { id: itemId })).time;
    expect(time).toMatchObject({ original: 480, ownOriginal: 480, remaining: 360, mayEditOriginal: true });
    const history = (await listItemHistory(db(), member.actor, itemId)).find((row) => row.field === "original-estimate");
    expect([history?.from, history?.to]).toEqual([null, "8h"]);
    expect(await code(() => setOriginalEstimate(db(), viewer.actor, { itemId, shown: 480, minutes: 60 }))).toBe(
      "forbidden",
    );

    // Hours: the estimate is the original estimate; the points one is hidden but kept.
    await db().update(projects).set({ estimateUnit: "hours" }).where(eq(projects.id, projectId));
    try {
      time = (await getItem(db(), member.actor, { id: itemId })).time;
      expect(time).toMatchObject({ original: 180, ownOriginal: null, remaining: 60, mayEditOriginal: false });
      expect(await code(() => setOriginalEstimate(db(), member.actor, { itemId, shown: 480, minutes: 60 }))).toBe(
        "validation_failed",
      );
    } finally {
      await db().update(projects).set({ estimateUnit: "points" }).where(eq(projects.id, projectId));
    }
    expect((await getItem(db(), member.actor, { id: itemId })).time.original).toBe(480);
  });

  it("takes a points project's original estimate on the create form, and refuses it in an hours project", async () => {
    const { itemId } = await createTestItem(member.actor, projectId, { originalEstimate: "2h 30m" });
    expect((await getItem(db(), member.actor, { id: itemId })).time).toMatchObject({ original: 150, ownOriginal: 150 });
    const history = (await listItemHistory(db(), member.actor, itemId)).find((row) => row.field === "original-estimate");
    expect([history?.from, history?.to]).toEqual([null, "2h 30m"]);
    for (const wrong of ["2 hours", "0m", "1000h"]) {
      expect(await code(() => createTestItem(member.actor, projectId, { originalEstimate: wrong }))).toBe(
        "validation_failed",
      );
    }
    await db().update(projects).set({ estimateUnit: "hours" }).where(eq(projects.id, projectId));
    try {
      expect(await code(() => createTestItem(member.actor, projectId, { originalEstimate: "2h" }))).toBe(
        "validation_failed",
      );
    } finally {
      await db().update(projects).set({ estimateUnit: "points" }).where(eq(projects.id, projectId));
    }
  });
});

describe("the activity's history and access (D11)", () => {
  it("hides comments and work logs of a restricted item exactly as a missing one", async () => {
    const itemId = await newItem({ restriction: { userIds: [member.user.id], groupIds: [] } });
    const { commentId } = await comment(member.actor, itemId, "Hidden");
    const { logId } = await log(member.actor, itemId, 30);
    for (const run of [
      (id: string) => listComments(db(), other.actor, { itemId: id }),
      (id: string) => listWorkLogs(db(), other.actor, id),
      (id: string) => comment(other.actor, id, "x"),
      (id: string) => log(other.actor, id, 5),
      (id: string) => findCommentPeople(db(), other.actor, { itemId: id, query: "mi" }),
    ]) {
      expect(await code(() => run(itemId))).toBe("not_found");
      expect(await code(() => run(randomUUID()))).toBe("not_found");
    }
    expect(await code(() => setReaction(db(), other.actor, { commentId, emoji: "👍", on: true }))).toBe("not_found");
    expect(await code(() => correctWorkLog(db(), other.actor, { logId, replacement: null }))).toBe("not_found");
    expect(await code(() => deleteComment(db(), projectAdmin.actor, { commentId }))).toBe("not_found");
  });
});

describe("live updates (D20)", () => {
  it("tells the item's readers after commit, with its ID only", async () => {
    const hub = new LiveHub(db(), getEnv().DATABASE_URL);
    await hub.start();
    try {
      const itemId = await newItem();
      const restricted = await newItem({ restriction: { userIds: [member.user.id], groupIds: [] } });
      const heard = (who: Person, id: string) => {
        const messages: LiveMessage[] = [];
        const stream: LiveStream = {
          userId: who.actor.userId,
          sessionId: who.actor.sessionId,
          topic: { kind: "item", projectId, itemId: id },
          write: (text) => {
            for (const line of text.split("\n")) if (line.startsWith("data: ")) messages.push(JSON.parse(line.slice(6)));
          },
          end: () => {},
        };
        hub.add(stream);
        return messages;
      };
      const viewerHears = heard(viewer, itemId);
      const outsiderHears = heard(other, restricted);
      const wait = async () => {
        for (let waited = 0; viewerHears.length === 0 && waited < 5000; waited += 25) await delay(25);
      };
      const { commentId } = await comment(member.actor, itemId, "Live");
      await wait();
      expect(viewerHears).toEqual([{ type: "item.changed", itemId }]);
      for (const change of [
        () => setReaction(db(), other.actor, { commentId, emoji: "👍", on: true }),
        () => log(member.actor, itemId, 10),
        () => deleteComment(db(), member.actor, { commentId }),
      ]) {
        viewerHears.length = 0;
        await change();
        await wait();
        expect(viewerHears).toEqual([{ type: "item.changed", itemId }]);
      }
      await comment(member.actor, restricted, "Not for Otto");
      await delay(300);
      // A stream on a hidden item is only ever told it has no access.
      expect(outsiderHears.filter((message) => message.type !== "access.lost")).toEqual([]);
    } finally {
      await hub.stop();
    }
  });
});

describe("comment text and notes stay out of audit and logs", () => {
  it("never writes them to audit rows", async () => {
    const rows = await db()
      .select({ details: auditEvents.details })
      .from(auditEvents)
      .where(and(sql`${auditEvents.event} in ('comments.deleted-by-admin', 'time-tracking.log-corrected-by-admin')`));
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(Object.keys(row.details as object).sort()).not.toContain("note");
  });
});
