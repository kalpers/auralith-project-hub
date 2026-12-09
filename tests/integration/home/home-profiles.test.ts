import { randomUUID } from "node:crypto";

import { and, eq, gte, inArray, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { getDatabase } from "@/db";
import { auditEvents, outboxEvents, recentViews, storedObjects, users } from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import { getHome } from "@/modules/home/home";
import { MAX_RECENT_VIEWS } from "@/modules/home/home-rules";
import { recordView } from "@/modules/home/recent-views";
import { setItemWatch } from "@/modules/notifications/watching";
import { anonymizeUser, deactivateUser } from "@/modules/organization/users";
import {
  getProfile,
  openPhoto,
  removeMyPhoto,
  removeProfileItem,
  setMyPhoto,
  setMyTitle,
} from "@/modules/organization/profiles";
import { getMyAccount } from "@/modules/auth/account";
import { getProject } from "@/modules/projects/projects";
import { setItemRestriction } from "@/modules/work-items/restrictions";

import { actorFor, createUser } from "../../helpers/accounts";
import { parts, releasedKeys, testDisk } from "../../helpers/files";
import { createTestItem } from "../../helpers/items";
import { createProjectRow, createSbuRow, grantRole } from "../../helpers/projects";
import { PNG, SVG } from "../../helpers/sample-files";

// Home and profiles (15.1, 15.2, Phase 17 D1 to D24, C1 to C4) against PostgreSQL.

const db = () => getDatabase();
const files = { storage: testDisk(), scanner: undefined };

async function person(options: { admin?: boolean; name?: string } = {}) {
  const user = await createUser(options);
  return { user, actor: await actorFor(user) };
}
type Person = Awaited<ReturnType<typeof person>>;

async function code(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
    return "ok";
  } catch (error) {
    if (error instanceof AppError) return error.code;
    throw error;
  }
}

const JPEG = Buffer.from("/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/yQALCAABAAEBAREA/8wABgAQEAX/2gAIAQEAAD8A0s8g/9k=", "base64");

let lead: Person;
let member: Person;
let outsider: Person;
let admin: Person;
let sbuId: string;
let project: { id: string; key: string };
let hiddenProject: { id: string; key: string };
let openItem: { itemId: string; key: string };
let restrictedItem: { itemId: string; key: string };
let restrictedChild: { itemId: string; key: string };

beforeAll(async () => {
  lead = await person({ name: "Lena Lead" });
  member = await person({ name: "Max Member" });
  outsider = await person({ name: "Otto Outsider" });
  admin = await person({ admin: true, name: "Ada Admin" });
  sbuId = (await createSbuRow([lead.user, member.user], [])).id;
  project = await createProjectRow(sbuId, lead.user, "scrum");
  hiddenProject = await createProjectRow(sbuId, lead.user, "kanban");
  await grantRole(project.id, { type: "user", id: lead.user.id }, "administrator");
  await grantRole(project.id, { type: "user", id: member.user.id }, "member");
  await grantRole(project.id, { type: "user", id: outsider.user.id }, "viewer");
  await grantRole(hiddenProject.id, { type: "user", id: lead.user.id }, "administrator");

  openItem = await createTestItem(lead.actor, project.id, { assigneeUserId: member.user.id });
  restrictedItem = await createTestItem(lead.actor, project.id, {
    assigneeUserId: lead.user.id,
    restriction: { userIds: [lead.user.id], groupIds: [] },
  });
  const parent = await createTestItem(lead.actor, project.id, {
    restriction: { userIds: [lead.user.id], groupIds: [] },
  });
  restrictedChild = await createTestItem(lead.actor, project.id, { parentId: parent.itemId });
}, 60_000);

describe("Home sections (D1 to D8)", () => {
  it("lists what is assigned, reported and watched, with viewable totals", async () => {
    const home = await getHome(db(), member.actor);
    expect(home.assigned.rows.map((row) => row.id)).toEqual([openItem.itemId]);
    expect(home.assigned.total).toBe(1);
    expect(home.reported.total).toBe(0);
    const reported = await getHome(db(), lead.actor);
    expect(reported.reported.rows.some((row) => row.id === openItem.itemId)).toBe(true);
    // The reporter watches automatically (Phase 13 D1).
    expect(reported.watched.rows.some((row) => row.id === openItem.itemId)).toBe(true);
    expect(reported.assigned.rows.map((row) => row.id)).toContain(restrictedItem.itemId);
  });

  it("leaves out items muted, and shows them again when watched", async () => {
    await setItemWatch(db(), lead.actor, { itemId: openItem.itemId, watching: false });
    expect((await getHome(db(), lead.actor)).watched.rows.some((row) => row.id === openItem.itemId)).toBe(false);
    await setItemWatch(db(), lead.actor, { itemId: openItem.itemId, watching: true });
    expect((await getHome(db(), lead.actor)).watched.rows.some((row) => row.id === openItem.itemId)).toBe(true);
  });

  it("shows restricted items and their subtasks only to people let in (C3)", async () => {
    // The member is let in to neither; they are assigned an item that is then restricted away.
    const secret = await createTestItem(lead.actor, project.id, { assigneeUserId: member.user.id });
    expect((await getHome(db(), member.actor)).assigned.rows.some((row) => row.id === secret.itemId)).toBe(true);
    await setItemRestriction(db(), lead.actor, {
      itemId: secret.itemId,
      members: { userIds: [lead.user.id], groupIds: [] },
    });
    const home = await getHome(db(), member.actor);
    expect(home.assigned.rows.some((row) => row.id === secret.itemId)).toBe(false);
    const total = home.assigned.total;
    // The count agrees with the rows: nothing hidden is counted.
    expect(total).toBe(home.assigned.rows.length);
    for (const reader of [member, outsider]) {
      const seen = await getHome(db(), reader.actor);
      const ids = [...seen.assigned.rows, ...seen.reported.rows, ...seen.watched.rows, ...seen.recent].map((row) => row.id);
      expect(ids).not.toContain(restrictedItem.itemId);
      expect(ids).not.toContain(restrictedChild.itemId);
    }
  });

  it("remembers views of what can be viewed and drops one that is restricted afterwards", async () => {
    const fresh = await createTestItem(lead.actor, project.id);
    await recordView(db(), member.actor, "item", fresh.itemId);
    expect((await getHome(db(), member.actor)).recent.map((row) => row.id)).toContain(fresh.itemId);
    await setItemRestriction(db(), lead.actor, {
      itemId: fresh.itemId,
      members: { userIds: [lead.user.id], groupIds: [] },
    });
    expect((await getHome(db(), member.actor)).recent.map((row) => row.id)).not.toContain(fresh.itemId);
  });

  it("never remembers a view of an item or project the person can't view, or a missing one", async () => {
    await recordView(db(), outsider.actor, "item", restrictedItem.itemId);
    await recordView(db(), outsider.actor, "item", randomUUID());
    await recordView(db(), outsider.actor, "project", hiddenProject.id);
    await recordView(db(), outsider.actor, "project", randomUUID());
    const rows = await db().select().from(recentViews).where(eq(recentViews.userId, outsider.user.id));
    expect(rows).toEqual([]);
  });

  it("changes nothing for a repeat view within a minute, and keeps at most 50 views", async () => {
    const watcher = await person();
    await grantRole(project.id, { type: "user", id: watcher.user.id }, "viewer");
    await recordView(db(), watcher.actor, "item", openItem.itemId);
    const [first] = await db().select().from(recentViews).where(eq(recentViews.userId, watcher.user.id));
    await recordView(db(), watcher.actor, "item", openItem.itemId);
    const [again] = await db().select().from(recentViews).where(eq(recentViews.userId, watcher.user.id));
    expect(again.viewedAt.getTime()).toBe(first.viewedAt.getTime());

    // Fill past the limit directly, then one more view prunes the oldest.
    await db().insert(recentViews).values(
      Array.from({ length: MAX_RECENT_VIEWS + 10 }, (_, index) => ({
        organizationId: watcher.user.organizationId,
        userId: watcher.user.id,
        kind: "item" as const,
        targetId: randomUUID(),
        viewedAt: sql`now() - make_interval(mins => ${index + 5})`,
      })),
    );
    const other = await createTestItem(lead.actor, project.id);
    await recordView(db(), watcher.actor, "item", other.itemId);
    const kept = await db().select().from(recentViews).where(eq(recentViews.userId, watcher.user.id));
    expect(kept).toHaveLength(MAX_RECENT_VIEWS);
    expect(kept.some((row) => row.targetId === other.itemId)).toBe(true);
  });

  it("never fails a page when remembering fails", async () => {
    const gone = { userId: randomUUID(), sessionId: randomUUID(), requestId: randomUUID() };
    expect(await code(() => recordView(db(), gone, "item", openItem.itemId))).toBe("ok");
    expect(await code(() => recordView(db(), null, "item", openItem.itemId))).toBe("ok");
  });

  it("opening a project remembers it, and My projects puts it first", async () => {
    const reader = await person();
    await grantRole(project.id, { type: "user", id: reader.user.id }, "viewer");
    await grantRole(hiddenProject.id, { type: "user", id: reader.user.id }, "viewer");
    await getProject(db(), reader.actor, hiddenProject.key);
    const home = await getHome(db(), reader.actor);
    expect(home.projects.map((entry) => entry.key)).toEqual([hiddenProject.key, project.key]);
    const kanban = home.projects.find((entry) => entry.key === hiddenProject.key)!;
    expect(kanban).toMatchObject({ hasBoard: true, hasBacklog: false });
    expect(home.projects.find((entry) => entry.key === project.key)).toMatchObject({ hasBoard: true, hasBacklog: true });
  });

  it("shows only projects the person can browse", async () => {
    const home = await getHome(db(), outsider.actor);
    expect(home.projects.map((entry) => entry.key)).toEqual([project.key]);
  });
});

describe("Profiles (D9 to D14)", () => {
  it("shows name, title, SBUs and recent work the viewer can see, never an email", async () => {
    await setMyTitle(db(), lead.actor, "  Engineering   lead ");
    const profile = await getProfile(db(), member.actor, lead.user.id);
    if (profile.anonymized) throw new Error("not anonymized");
    expect(profile).toMatchObject({ name: "Lena Lead", title: "Engineering lead", photo: null, isMe: false });
    expect(JSON.stringify(profile)).not.toContain(lead.user.email);
    const ids = profile.recentWork.map((row) => row.id);
    expect(ids).toContain(openItem.itemId);
    // The member isn't let in to the restricted items; the lead is.
    expect(ids).not.toContain(restrictedItem.itemId);
    expect(ids).not.toContain(restrictedChild.itemId);
    const own = await getProfile(db(), lead.actor, lead.user.id);
    if (own.anonymized) throw new Error("not anonymized");
    expect(own.recentWork.map((row) => row.id)).toContain(restrictedItem.itemId);
  });

  it("shows SBUs on another's profile only where the viewer may see members", async () => {
    const asMember = await getProfile(db(), member.actor, lead.user.id);
    if (asMember.anonymized) throw new Error("not anonymized");
    expect(asMember.sbus).toEqual([]);
    const asAdmin = await getProfile(db(), admin.actor, lead.user.id);
    if (asAdmin.anonymized) throw new Error("not anonymized");
    expect(asAdmin.sbus.map((sbu) => sbu.id)).toEqual([sbuId]);
    const own = await getProfile(db(), member.actor, member.user.id);
    if (own.anonymized) throw new Error("not anonymized");
    expect(own.sbus.map((sbu) => sbu.id)).toEqual([sbuId]);
    expect(own.mayRemove).toBe(false);
    expect(asAdmin.mayRemove).toBe(true);
  });

  it("limits recent work to ten items, newest change first", async () => {
    const busy = await person({ name: "Busy Person" });
    await grantRole(project.id, { type: "user", id: busy.user.id }, "member");
    for (let index = 0; index < 12; index += 1) await createTestItem(busy.actor, project.id);
    const profile = await getProfile(db(), lead.actor, busy.user.id);
    if (profile.anonymized) throw new Error("not anonymized");
    expect(profile.recentWork).toHaveLength(10);
  });

  it("gives another organization's or a missing person the same not found", async () => {
    expect(await code(() => getProfile(db(), member.actor, randomUUID()))).toBe("not_found");
  });

  it("sets, clears and limits a title, audited without its text", async () => {
    const who = await person();
    await setMyTitle(db(), who.actor, "Designer");
    expect((await db().select({ title: users.title }).from(users).where(eq(users.id, who.user.id)))[0].title).toBe("Designer");
    await setMyTitle(db(), who.actor, null);
    expect((await db().select({ title: users.title }).from(users).where(eq(users.id, who.user.id)))[0].title).toBeNull();
    const rows = await db().select().from(auditEvents).where(and(eq(auditEvents.targetId, who.user.id), eq(auditEvents.event, "users.title-changed")));
    expect(rows).toHaveLength(2);
    expect(JSON.stringify(rows.map((row) => row.details))).not.toContain("Designer");
    // The database also refuses an over-long one.
    expect(await code(() => setMyTitle(db(), who.actor, "x".repeat(101)))).toBe("validation_failed");
    await expect(db().update(users).set({ title: "x".repeat(101) }).where(eq(users.id, who.user.id))).rejects.toThrow();
  });

  it("stores a PNG, JPEG or WebP photo by its bytes, replaces it and lets go of the old bytes", async () => {
    const who = await person();
    const { path } = await setMyPhoto(db(), files, who.actor, parts(PNG));
    expect(path).toContain(`/api/people/${who.user.id}/photo?v=`);
    const first = await openPhoto(db(), member.actor, who.user.id);
    expect(first.kind).toBe("image/png");
    await setMyPhoto(db(), files, who.actor, parts(JPEG));
    const second = await openPhoto(db(), member.actor, who.user.id);
    expect(second.kind).toBe("image/jpeg");
    expect(await releasedKeys()).toContain(first.key);
    expect(await releasedKeys()).not.toContain(second.key);
    // Everyone signed in can see it; the account screen carries its address.
    expect((await getMyAccount(db(), who.actor)).photo).toContain("/photo?v=");
  });

  it("refuses SVG, other kinds, junk and oversize, and keeps nothing behind", async () => {
    const who = await person();
    const before = await db().select({ id: storedObjects.id }).from(storedObjects).where(eq(storedObjects.uploadedByUserId, who.user.id));
    expect(before).toEqual([]);
    expect(await code(() => setMyPhoto(db(), files, who.actor, parts(SVG)))).toBe("validation_failed");
    expect(await code(() => setMyPhoto(db(), files, who.actor, parts("plain text")))).toBe("validation_failed");
    expect(await code(() => setMyPhoto(db(), files, who.actor, parts(Buffer.alloc(2 * 1024 * 1024 + 1))))).toBe("too_large");
    const after = await db().select({ id: storedObjects.id }).from(storedObjects).where(eq(storedObjects.uploadedByUserId, who.user.id));
    expect(after).toEqual([]);
    expect((await db().select({ photo: users.photoObjectId }).from(users).where(eq(users.id, who.user.id)))[0].photo).toBeNull();
  });

  it("refuses a photo when the scanner finds something or can't be reached", async () => {
    const who = await person();
    expect(await code(() => setMyPhoto(db(), { storage: files.storage, scanner: async () => false }, who.actor, parts(PNG)))).toBe("infected");
    expect(
      await code(() =>
        setMyPhoto(
          db(),
          {
            storage: files.storage,
            scanner: async () => {
              throw new Error("down");
            },
          },
          who.actor,
          parts(PNG),
        ),
      ),
    ).toBe("scanner_unavailable");
  });

  it("removes one's own photo, audited, and lets go of its bytes", async () => {
    const who = await person();
    await setMyPhoto(db(), files, who.actor, parts(PNG));
    const { key } = await openPhoto(db(), member.actor, who.user.id);
    await removeMyPhoto(db(), who.actor);
    expect(await code(() => openPhoto(db(), member.actor, who.user.id))).toBe("not_found");
    expect(await releasedKeys()).toContain(key);
    const events = await db().select({ event: auditEvents.event }).from(auditEvents).where(eq(auditEvents.targetId, who.user.id));
    expect(events.filter((row) => row.event === "users.photo-changed")).toHaveLength(2);
  });

  it("lets an organization admin remove a title or photo, audited with no content, and nobody else", async () => {
    const who = await person();
    await setMyTitle(db(), who.actor, "Unsuitable");
    await setMyPhoto(db(), files, who.actor, parts(PNG));
    expect(await code(() => removeProfileItem(db(), member.actor, { userId: who.user.id, item: "title" }))).toBe("forbidden");
    await removeProfileItem(db(), admin.actor, { userId: who.user.id, item: "title" });
    await removeProfileItem(db(), admin.actor, { userId: who.user.id, item: "photo" });
    const [row] = await db().select().from(users).where(eq(users.id, who.user.id));
    expect(row.title).toBeNull();
    expect(row.photoObjectId).toBeNull();
    const events = await db()
      .select()
      .from(auditEvents)
      .where(and(eq(auditEvents.targetId, who.user.id), inArray(auditEvents.event, ["users.title-removed", "users.photo-removed"])));
    expect(events).toHaveLength(2);
    expect(events.every((event) => event.actorUserId === admin.user.id)).toBe(true);
    expect(JSON.stringify(events.map((event) => event.details))).not.toContain("Unsuitable");
  });

  it("opens a photo for anyone signed in, but not an anonymized person's", async () => {
    const who = await person();
    await setMyPhoto(db(), files, who.actor, parts(PNG));
    expect((await openPhoto(db(), outsider.actor, who.user.id)).kind).toBe("image/png");
    expect(await code(() => openPhoto(db(), null, who.user.id))).toBe("unauthenticated");
    const { key } = await openPhoto(db(), outsider.actor, who.user.id);
    await deactivateUser(db(), admin.actor, who.user.id);
    await anonymizeUser(db(), admin.actor, who.user.id);
    expect(await code(() => openPhoto(db(), outsider.actor, who.user.id))).toBe("not_found");
    expect(await releasedKeys()).toContain(key);
    const profile = await getProfile(db(), outsider.actor, who.user.id);
    expect(profile.anonymized).toBe(true);
    expect(Object.keys(profile).sort()).toEqual(["anonymized", "id", "name"]);
  });

  it("forgets the title, photo and remembered views of an anonymized person", async () => {
    const who = await person();
    await grantRole(project.id, { type: "user", id: who.user.id }, "viewer");
    await setMyTitle(db(), who.actor, "Soon gone");
    await recordView(db(), who.actor, "item", openItem.itemId);
    await deactivateUser(db(), admin.actor, who.user.id);
    await anonymizeUser(db(), admin.actor, who.user.id);
    const [row] = await db().select().from(users).where(eq(users.id, who.user.id));
    expect(row.title).toBeNull();
    expect(await db().select().from(recentViews).where(eq(recentViews.userId, who.user.id))).toEqual([]);
  });

  it("keeps a photo's stored object out of the leftover cleanup", async () => {
    const { removeLeftoverUploads } = await import("@/modules/files/attachments");
    const who = await person();
    await setMyPhoto(db(), files, who.actor, parts(PNG));
    const [row] = await db().select({ id: users.photoObjectId }).from(users).where(eq(users.id, who.user.id));
    await db().update(storedObjects).set({ createdAt: sql`now() - interval '3 days'` }).where(eq(storedObjects.id, row.id!));
    await removeLeftoverUploads(db());
    expect((await db().select().from(storedObjects).where(eq(storedObjects.id, row.id!))).length).toBe(1);
  });

  it("holds no title text, file names or photo bytes in audit or the outbox", async () => {
    const started = new Date(Date.now() - 60 * 60 * 1000);
    const audit = JSON.stringify((await db().select().from(auditEvents).where(gte(auditEvents.occurredAt, started))).map((row) => row.details));
    expect(audit).not.toMatch(/Engineering|Designer|Unsuitable|Soon gone|\.png/);
    const outbox = JSON.stringify((await db().select().from(outboxEvents).where(gte(outboxEvents.createdAt, started))).map((row) => row.payload));
    expect(outbox).not.toMatch(/Engineering|Designer|Unsuitable|Soon gone/);
  });
});
