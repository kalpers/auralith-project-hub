import { randomBytes, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:net";
import { setTimeout as delay } from "node:timers/promises";

import { and, count, eq, inArray, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { getEnv } from "@/config/env";
import { getDatabase } from "@/db";
import { auditEvents, itemAttachments, organizations, storedObjects, workItems } from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import { MissingObjectError } from "@/infrastructure/files/file-storage";
import { createClamavScanner } from "@/infrastructure/scanning/clamav";
import {
  discardPendingAttachment,
  openAttachment,
  removeAttachment,
  removeLeftoverUploads,
} from "@/modules/files/attachments";
import { downloadAttachment } from "@/modules/files/downloads";
import { createFileHandlers } from "@/modules/files/file-events";
import { MAX_ATTACHMENTS_PER_ITEM, MAX_UPLOADS_AT_ONCE, MEGABYTE } from "@/modules/files/file-rules";
import { LiveHub, type LiveStream } from "@/modules/live-updates/live-hub";
import type { LiveMessage } from "@/modules/live-updates/live-rules";
import { getSettings, updateSettings } from "@/modules/organization/settings";
import type { Actor } from "@/modules/permissions/authorize";
import { setItemFieldValue } from "@/modules/fields/field-values";
import { createField } from "@/modules/fields/fields";
import { getProjectFieldSetup, setProjectTypeFields } from "@/modules/fields/project-fields";
import { setItemRestriction } from "@/modules/work-items/restrictions";
import { getItem, listItemHistory, updateItemField } from "@/modules/work-items/work-items";

import { actorFor, createUser } from "../../helpers/accounts";
import { attachmentRow, hoursAgo, parts, releasedKeys, testDisk, upload } from "../../helpers/files";
import { createTestItem, paragraphDoc } from "../../helpers/items";
import { builtInTypeId, createProjectRow, createSbuRow, grantRole } from "../../helpers/projects";
import { HTML, PNG } from "../../helpers/sample-files";

// Attachments on work items (Phase 11 D6 to D25).

const db = () => getDatabase();
const storage = testDisk();

async function person(options: { admin?: boolean; name?: string } = {}) {
  const user = await createUser(options);
  return { user, actor: await actorFor(user) };
}
type Person = Awaited<ReturnType<typeof person>>;

let orgAdmin: Person;
let projectAdmin: Person;
let member: Person;
let other: Person;
let viewer: Person;
let stranger: Person;
let projectId: string;

beforeAll(async () => {
  orgAdmin = await person({ admin: true });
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

const newItem = async (actor = member.actor, overrides = {}) => (await createTestItem(actor, projectId, overrides)).itemId;
const versionOf = async (itemId: string) =>
  (await db().select({ version: workItems.version }).from(workItems).where(eq(workItems.id, itemId)))[0].version;
const objectOf = async (attachmentId: string) =>
  (
    await db()
      .select({ id: storedObjects.id, key: storedObjects.key })
      .from(itemAttachments)
      .innerJoin(storedObjects, eq(storedObjects.id, itemAttachments.storedObjectId))
      .where(eq(itemAttachments.id, attachmentId))
  )[0];
const attachmentHistory = async (actor: Actor, itemId: string) =>
  (await listItemHistory(db(), actor, itemId))
    .filter((row) => row.field === "attachment")
    .map((row) => ({ from: row.from, to: row.to }));
const image = (attachmentId: string) => ({ type: "image", attrs: { attachmentId, alt: null, width: null } });
const docWith = (...images: string[]) => ({
  type: "doc",
  content: [...paragraphDoc("See below").content, ...images.map(image)],
});

async function setLimit(megabytes: number) {
  await db().update(organizations).set({ maxUploadMegabytes: megabytes });
}

describe("uploading to an item (D6 to D9, D12, D15)", () => {
  it("stores the file, knows it by its bytes, and records it in history and the version", async () => {
    const itemId = await newItem();
    const before = await versionOf(itemId);
    const shown = await upload(storage, member.actor, { itemId }, PNG, { name: "diagram.txt" });
    // The bytes decide what it is, not the name.
    expect(shown).toMatchObject({ name: "diagram.txt", kind: "image/png", size: PNG.length, width: 1, height: 1 });
    expect(shown.uploadedBy).toEqual({ id: member.user.id, name: "Mira Member" });
    expect(await versionOf(itemId)).toBe(before + 1);

    const item = await getItem(db(), viewer.actor, { id: itemId });
    expect(item.attachments.map((a) => ({ id: a.id, mayRemove: a.mayRemove }))).toEqual([
      { id: shown.id, mayRemove: false },
    ]);
    expect((await getItem(db(), member.actor, { id: itemId })).attachments[0].mayRemove).toBe(true);
    expect(await attachmentHistory(viewer.actor, itemId)).toEqual([{ from: null, to: "diagram.txt" }]);

    const response = await downloadAttachment(db(), storage, viewer.actor, {
      attachmentId: shown.id,
      download: false,
      method: "GET",
      headers: new Headers(),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("content-disposition")).toMatch(/^inline;/);
    expect(Buffer.from(await response.arrayBuffer()).equals(PNG)).toBe(true);
  });

  it("names a pasted image by the time, and sends unknown kinds only as downloads", async () => {
    const itemId = await newItem();
    const pasted = await upload(storage, member.actor, { itemId }, PNG, { name: "image.png", unnamed: true });
    expect(pasted.name).toMatch(/^pasted-image-\d{8}-\d{6}\.png$/);

    const page = await upload(storage, member.actor, { itemId }, HTML, { name: "page.html" });
    const response = await downloadAttachment(db(), storage, member.actor, {
      attachmentId: page.id,
      download: false,
      method: "GET",
      headers: new Headers(),
    });
    expect(response.headers.get("content-type")).toBe("application/octet-stream");
    expect(response.headers.get("content-disposition")).toMatch(/^attachment;/);
    expect(response.headers.get("content-security-policy")).toContain("sandbox");
    await response.body?.cancel();
  });

  it("sends a part, and nothing again when the browser has it", async () => {
    const itemId = await newItem();
    const bytes = randomBytes(10_000);
    const shown = await upload(storage, member.actor, { itemId }, bytes, { name: "data.bin" });
    const part = await downloadAttachment(db(), storage, member.actor, {
      attachmentId: shown.id,
      download: true,
      method: "GET",
      headers: new Headers({ range: "bytes=100-199" }),
    });
    expect(part.status).toBe(206);
    expect(part.headers.get("content-range")).toBe("bytes 100-199/10000");
    expect(Buffer.from(await part.arrayBuffer()).equals(bytes.subarray(100, 200))).toBe(true);
    const again = await downloadAttachment(db(), storage, member.actor, {
      attachmentId: shown.id,
      download: true,
      method: "GET",
      headers: new Headers({ "if-none-match": part.headers.get("etag")! }),
    });
    expect(again.status).toBe(304);
  });

  it("streams 100 MB without holding it in memory (D6)", async () => {
    const itemId = await newItem();
    const block = randomBytes(MEGABYTE);
    async function* hundred() {
      for (let sent = 0; sent < 100; sent += 1) yield block;
    }
    global.gc?.();
    const before = process.memoryUsage();
    const shown = await upload(storage, member.actor, { itemId }, "", { body: hundred(), name: "big.bin" });
    const after = process.memoryUsage();
    expect(shown.size).toBe(100 * MEGABYTE);
    // Far less than the file, whatever the collector has done meanwhile.
    expect(after.heapUsed + after.arrayBuffers - (before.heapUsed + before.arrayBuffers)).toBeLessThan(40 * MEGABYTE);
  });

  it("refuses a download at once when the reader loses access", async () => {
    const itemId = await newItem();
    const shown = await upload(storage, member.actor, { itemId }, "x");
    expect(await code(() => openAttachment(db(), other.actor, shown.id))).toBe("ok");
    await setItemRestriction(db(), member.actor, { itemId, members: { userIds: [member.user.id], groupIds: [] } });
    expect(await code(() => openAttachment(db(), other.actor, shown.id))).toBe("not_found");
    expect(await code(() => openAttachment(db(), other.actor, randomUUID()))).toBe("not_found");
    expect(await code(() => openAttachment(db(), member.actor, shown.id))).toBe("ok");
  });

  it("needs 'attach files'; hidden items are not found", async () => {
    const itemId = await newItem();
    expect(await code(() => upload(storage, viewer.actor, { itemId }, "x"))).toBe("forbidden");
    expect(await code(() => upload(storage, stranger.actor, { itemId }, "x"))).toBe("not_found");
    expect(await code(() => upload(storage, null, { itemId }, "x"))).toBe("unauthenticated");
    expect((await getItem(db(), member.actor, { id: itemId })).attachments).toEqual([]);
  });

  it("refuses files over the organization's limit, before and while reading, and keeps nothing", async () => {
    const itemId = await newItem();
    const objects = async () => (await db().select({ total: count() }).from(storedObjects))[0].total;
    await setLimit(1);
    try {
      const before = await objects();
      expect(await code(() => upload(storage, member.actor, { itemId }, "x", { declaredSize: MEGABYTE + 1 }))).toBe(
        "too_large",
      );
      expect(await objects()).toBe(before);
      const big = randomBytes(MEGABYTE + 1);
      expect(await code(() => upload(storage, member.actor, { itemId }, big))).toBe("too_large");
      // The object made for it is let go of again, and its bytes removed after commit.
      expect(await objects()).toBe(before);
      expect(await code(() => upload(storage, member.actor, { itemId }, randomBytes(MEGABYTE)))).toBe("ok");
    } finally {
      await setLimit(100);
    }
    expect((await getItem(db(), member.actor, { id: itemId })).attachments).toHaveLength(1);
  });

  it("allows five uploads at once per person (D6)", async () => {
    const itemId = await newItem();
    let open = () => {};
    const gate = new Promise<void>((resolve) => (open = resolve));
    let started = 0;
    async function* waiting() {
      started += 1;
      await gate;
      yield Buffer.from("done");
    }
    const running = Array.from({ length: MAX_UPLOADS_AT_ONCE }, () =>
      upload(storage, member.actor, { itemId }, "", { body: waiting() }),
    );
    for (let waited = 0; started < MAX_UPLOADS_AT_ONCE && waited < 5000; waited += 20) await delay(20);
    expect(await code(() => upload(storage, member.actor, { itemId }, "x"))).toBe("too_many");
    // Someone else isn't held up.
    expect(await code(() => upload(storage, other.actor, { itemId }, "x"))).toBe("ok");
    open();
    expect(await Promise.all(running)).toHaveLength(MAX_UPLOADS_AT_ONCE);
    expect(await code(() => upload(storage, member.actor, { itemId }, "x"))).toBe("ok");
  });

  it("holds at most 200 attachments on an item, removed ones not counted (D11)", async () => {
    const itemId = await newItem();
    const ids = [];
    for (let made = 0; made < MAX_ATTACHMENTS_PER_ITEM; made += 1) ids.push(await attachmentRow(member.user, itemId));
    expect(await code(() => upload(storage, member.actor, { itemId }, "x"))).toBe("too_many_files");
    await removeAttachment(db(), member.actor, { attachmentId: ids[0] });
    expect(await code(() => upload(storage, member.actor, { itemId }, "x"))).toBe("ok");
  });

  it("tells the item's readers after commit, with its ID only (D24)", async () => {
    const hub = new LiveHub(db(), getEnv().DATABASE_URL);
    await hub.start();
    try {
      const itemId = await newItem();
      const messages: LiveMessage[] = [];
      const stream: LiveStream = {
        userId: viewer.actor.userId,
        sessionId: viewer.actor.sessionId,
        topic: { kind: "item", projectId, itemId },
        write: (text) => {
          for (const line of text.split("\n")) if (line.startsWith("data: ")) messages.push(JSON.parse(line.slice(6)));
        },
        end: () => {},
      };
      hub.add(stream);
      const shown = await upload(storage, member.actor, { itemId }, "x");
      for (let waited = 0; messages.length === 0 && waited < 5000; waited += 25) await delay(25);
      expect(messages).toEqual([{ type: "item.changed", itemId }]);
      messages.length = 0;
      await removeAttachment(db(), member.actor, { attachmentId: shown.id });
      for (let waited = 0; messages.length === 0 && waited < 5000; waited += 25) await delay(25);
      expect(messages).toEqual([{ type: "item.changed", itemId }]);
    } finally {
      await hub.stop();
    }
  });
});

describe("scanning (D10)", () => {
  it("refuses an infected file, records it with IDs only, and keeps nothing", async () => {
    const itemId = await newItem();
    const objects = async () => (await db().select({ total: count() }).from(storedObjects))[0].total;
    const before = await objects();
    const infected = async () => false;
    expect(await code(() => upload(storage, member.actor, { itemId }, "x", { scanner: infected, name: "bad.exe" }))).toBe(
      "infected",
    );
    expect(await objects()).toBe(before);
    const [audit] = await db()
      .select()
      .from(auditEvents)
      .where(and(eq(auditEvents.event, "files.infected-refused"), eq(auditEvents.targetId, itemId)));
    expect(audit.details).toEqual({ itemId, projectId });
    expect(JSON.stringify(audit)).not.toContain("bad.exe");

    expect(
      await code(() =>
        upload(storage, member.actor, { projectId }, "x", { scanner: infected }),
      ),
    ).toBe("infected");
    expect((await getItem(db(), member.actor, { id: itemId })).attachments).toEqual([]);
  });

  it("refuses the upload when the scanner can't be reached, and accepts a clean file", async () => {
    const itemId = await newItem();
    const broken = async () => {
      throw new Error("ECONNREFUSED");
    };
    expect(await code(() => upload(storage, member.actor, { itemId }, "x", { scanner: broken }))).toBe(
      "scanner_unavailable",
    );
    const clean = await upload(storage, member.actor, { itemId }, "x", { scanner: async () => true });
    expect(
      (await db().select({ scan: storedObjects.scan }).from(storedObjects).where(eq(storedObjects.id, (await objectOf(clean.id)).id)))[0]
        .scan,
    ).toBe("clean");
  });

  it("speaks ClamAV's INSTREAM: clean, infected, and no answer", async () => {
    const answers = ["stream: OK\0", "stream: Eicar-Test-Signature FOUND\0", ""];
    const received: Buffer[] = [];
    const server: Server = createServer((socket) => {
      const chunks: Buffer[] = [];
      socket.on("data", (data: Buffer) => {
        chunks.push(data);
        const all = Buffer.concat(chunks);
        // The command, then chunks each after their length, ending with a length of zero.
        if (all.subarray(-4).equals(Buffer.alloc(4))) {
          received.push(all);
          const answer = answers.shift()!;
          if (answer) socket.end(answer);
          else socket.destroy();
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const port = (server.address() as { port: number }).port;
      const scanner = createClamavScanner({ host: "127.0.0.1", port });
      expect(await scanner(parts("hello"))).toBe(true);
      expect(received[0].subarray(0, 10).toString()).toBe("zINSTREAM\0");
      expect(received[0].readUInt32BE(10)).toBe(5);
      expect(await scanner(parts("x"))).toBe(false);
      await expect(scanner(parts("x"))).rejects.toThrow();
    } finally {
      server.close();
    }
    // Nothing listening.
    await expect(createClamavScanner({ host: "127.0.0.1", port: 1 })(parts("x"))).rejects.toThrow();
  });
});

describe("removing (D12, D14, D15)", () => {
  it("lets uploaders remove their own and admins any; history names it as removed", async () => {
    const itemId = await newItem();
    const mine = await upload(storage, member.actor, { itemId }, "a", { name: "mine.txt" });
    const theirs = await upload(storage, other.actor, { itemId }, "b", { name: "theirs.txt" });
    expect(await code(() => removeAttachment(db(), member.actor, { attachmentId: theirs.id }))).toBe("forbidden");
    expect(await code(() => removeAttachment(db(), viewer.actor, { attachmentId: mine.id }))).toBe("forbidden");
    expect(await code(() => removeAttachment(db(), stranger.actor, { attachmentId: mine.id }))).toBe("not_found");

    const { key } = await objectOf(mine.id);
    const before = await versionOf(itemId);
    await removeAttachment(db(), member.actor, { attachmentId: mine.id });
    await removeAttachment(db(), projectAdmin.actor, { attachmentId: theirs.id });
    expect(await versionOf(itemId)).toBe(before + 2);
    expect((await getItem(db(), member.actor, { id: itemId })).attachments).toEqual([]);
    expect(await code(() => removeAttachment(db(), member.actor, { attachmentId: mine.id }))).toBe("not_found");
    expect(await code(() => openAttachment(db(), member.actor, mine.id))).toBe("not_found");
    expect(await attachmentHistory(member.actor, itemId)).toEqual(
      expect.arrayContaining([
        { from: null, to: "mine.txt (removed)" },
        { from: "mine.txt (removed)", to: null },
        { from: "theirs.txt (removed)", to: null },
      ]),
    );

    // Its bytes are removed through the outbox, after commit.
    expect(await releasedKeys()).toContain(key);
    await createFileHandlers(storage)["files.object-released"]({ payload: { key } } as never);
    await expect(storage.read(key)).rejects.toThrow(MissingObjectError);
  });
});

describe("images in text (D17)", () => {
  it("copies an image from an item the person can see, sharing its bytes", async () => {
    const source = await newItem();
    const picture = await upload(storage, member.actor, { itemId: source }, PNG, { name: "chart.png" });
    const target = await newItem();
    const result = await updateItemField(db(), member.actor, {
      itemId: target,
      field: "description",
      shown: null,
      value: docWith(picture.id),
    });
    expect(result).toEqual({ outcome: "saved" });
    const item = await getItem(db(), member.actor, { id: target });
    expect(item.attachments).toHaveLength(1);
    const copy = item.attachments[0];
    expect(copy).toMatchObject({ name: "chart.png", kind: "image/png" });
    expect(copy.id).not.toBe(picture.id);
    expect((item.description as { content: { attrs?: { attachmentId?: string } }[] }).content[1].attrs?.attachmentId).toBe(
      copy.id,
    );
    expect((await objectOf(copy.id)).id).toBe((await objectOf(picture.id)).id);

    // Removing one keeps the bytes the other still shows.
    const { key } = await objectOf(picture.id);
    await removeAttachment(db(), member.actor, { attachmentId: picture.id });
    expect(await releasedKeys()).not.toContain(key);
    expect(await code(() => openAttachment(db(), member.actor, copy.id))).toBe("ok");
    await removeAttachment(db(), member.actor, { attachmentId: copy.id });
    expect(await releasedKeys()).toContain(key);
  });

  it("leaves out images the person can't see or that don't exist, and says how many", async () => {
    const hidden = await newItem(other.actor, { restriction: { userIds: [other.user.id], groupIds: [] } });
    const secret = await upload(storage, other.actor, { itemId: hidden }, PNG);
    const target = await newItem();
    const result = await updateItemField(db(), member.actor, {
      itemId: target,
      field: "description",
      shown: null,
      value: docWith(secret.id, randomUUID()),
    });
    expect(result).toEqual({ outcome: "saved", imagesLeftOut: 2 });
    const item = await getItem(db(), member.actor, { id: target });
    expect(item.attachments).toEqual([]);
    expect(JSON.stringify(item.description)).not.toContain(secret.id);
  });

  it("does the same in a long text field", async () => {
    const { fieldId } = await createField(db(), orgAdmin.actor, {
      name: `Steps ${randomUUID().slice(0, 8)}`,
      type: "long-text",
      help: "",
    });
    const taskType = await builtInTypeId("task");
    const setup = await getProjectFieldSetup(db(), projectAdmin.actor, projectId);
    const shown = setup.types.find((type) => type.id === taskType)!.fields;
    await setProjectTypeFields(db(), projectAdmin.actor, {
      projectId,
      itemTypeId: taskType,
      shown,
      fields: [...shown, { fieldId, required: false }],
    });
    const source = await newItem();
    const picture = await upload(storage, member.actor, { itemId: source }, PNG, { name: "steps.png" });
    const hidden = await newItem(other.actor, { restriction: { userIds: [other.user.id], groupIds: [] } });
    const secret = await upload(storage, other.actor, { itemId: hidden }, PNG);
    const target = await newItem();
    const result = await setItemFieldValue(db(), member.actor, {
      itemId: target,
      fieldId,
      shown: null,
      value: docWith(picture.id, secret.id),
    });
    expect(result).toMatchObject({ outcome: "saved", imagesLeftOut: 1 });
    const item = await getItem(db(), member.actor, { id: target });
    expect(item.attachments.map((a) => a.name)).toEqual(["steps.png"]);
    const stored = JSON.stringify(item.customFields);
    expect(stored).toContain(item.attachments[0].id);
    expect(stored).not.toContain(secret.id);
    expect(stored).not.toContain(picture.id);
  });

  it("keeps the item's own images as they are", async () => {
    const itemId = await newItem();
    const own = await upload(storage, member.actor, { itemId }, PNG);
    const before = await versionOf(itemId);
    const result = await updateItemField(db(), member.actor, {
      itemId,
      field: "description",
      shown: null,
      value: docWith(own.id),
    });
    expect(result).toEqual({ outcome: "saved" });
    expect((await getItem(db(), member.actor, { id: itemId })).attachments.map((a) => a.id)).toEqual([own.id]);
    expect(await versionOf(itemId)).toBe(before + 1);
  });
});

describe("the create form (D18)", () => {
  it("keeps uploads pending for their uploader alone, and attaches them to the new item", async () => {
    const file = await upload(storage, member.actor, { projectId }, "notes", { name: "notes.txt" });
    const pasted = await upload(storage, member.actor, { projectId }, PNG, { name: "image.png", unnamed: true });
    expect(await code(() => openAttachment(db(), member.actor, file.id))).toBe("ok");
    expect(await code(() => openAttachment(db(), other.actor, file.id))).toBe("not_found");
    expect(await code(() => upload(storage, viewer.actor, { projectId }, "x"))).toBe("forbidden");
    expect(await code(() => upload(storage, stranger.actor, { projectId }, "x"))).toBe("not_found");

    const itemId = await newItem(member.actor, {
      description: docWith(pasted.id),
      attachmentIds: [file.id, pasted.id],
    });
    const item = await getItem(db(), other.actor, { id: itemId });
    expect(item.attachments.map((a) => a.id).sort()).toEqual([file.id, pasted.id].sort());
    expect(JSON.stringify(item.description)).toContain(pasted.id);
    expect(await attachmentHistory(other.actor, itemId)).toHaveLength(2);
    expect(await code(() => openAttachment(db(), other.actor, file.id))).toBe("ok");
  });

  it("refuses someone else's pending upload, and one already used", async () => {
    const theirs = await upload(storage, other.actor, { projectId }, "x");
    expect(await code(() => newItem(member.actor, { attachmentIds: [theirs.id] }))).toBe("validation_failed");
    const mine = await upload(storage, member.actor, { projectId }, "x");
    await newItem(member.actor, { attachmentIds: [mine.id] });
    expect(await code(() => newItem(member.actor, { attachmentIds: [mine.id] }))).toBe("validation_failed");
    // A refused create attaches nothing.
    expect(await code(() => openAttachment(db(), other.actor, theirs.id))).toBe("ok");
  });

  it("leaves another's pending image out of a new item's text", async () => {
    const theirs = await upload(storage, other.actor, { projectId }, PNG);
    const itemId = await newItem(member.actor, { description: docWith(theirs.id) });
    const item = await getItem(db(), member.actor, { id: itemId });
    expect(item.attachments).toEqual([]);
    expect(JSON.stringify(item.description)).not.toContain(theirs.id);
  });

  it("lets the uploader discard one; anyone else finds nothing", async () => {
    const file = await upload(storage, member.actor, { projectId }, "x");
    const { key } = await objectOf(file.id);
    expect(await code(() => discardPendingAttachment(db(), other.actor, { attachmentId: file.id }))).toBe("not_found");
    await discardPendingAttachment(db(), member.actor, { attachmentId: file.id });
    expect(await code(() => openAttachment(db(), member.actor, file.id))).toBe("not_found");
    expect(await releasedKeys()).toContain(key);
  });

  it("removes pending uploads after a day, and objects nothing ever used", async () => {
    const old = await upload(storage, member.actor, { projectId }, "old");
    const recent = await upload(storage, member.actor, { projectId }, "recent");
    await db().update(itemAttachments).set({ createdAt: hoursAgo(25) }).where(eq(itemAttachments.id, old.id));
    const [orphan] = await db()
      .insert(storedObjects)
      .values({ organizationId: member.user.organizationId, uploadedByUserId: member.user.id, createdAt: hoursAgo(25) })
      .returning();
    const oldKey = (await objectOf(old.id)).key;

    expect(await removeLeftoverUploads(db())).toBeGreaterThanOrEqual(2);
    const left = await db()
      .select({ id: itemAttachments.id })
      .from(itemAttachments)
      .where(inArray(itemAttachments.id, [old.id, recent.id]));
    expect(left.map((row) => row.id)).toEqual([recent.id]);
    expect(await db().select().from(storedObjects).where(eq(storedObjects.id, orphan.id))).toEqual([]);
    expect(await releasedKeys()).toEqual(expect.arrayContaining([oldKey, orphan.key]));
  });
});

describe("the upload limit setting (D7)", () => {
  it("is 1 to 500 MB, and a change is audited with the values only", async () => {
    const settings = await getSettings(db(), orgAdmin.actor);
    expect(settings.maxUploadMegabytes).toBe(100);
    const save = (megabytes: number, expectedVersion: number) =>
      updateSettings(db(), orgAdmin.actor, {
        name: settings.name,
        requireTwoStep: settings.requireTwoStep,
        maxUploadMegabytes: megabytes,
        expectedVersion,
      });
    for (const wrong of [0, 501, 1.5]) expect(await code(() => save(wrong, settings.version))).toBe("validation_failed");
    await save(250, settings.version);
    const changed = await getSettings(db(), orgAdmin.actor);
    expect(changed.maxUploadMegabytes).toBe(250);
    const [audit] = await db()
      .select({ details: auditEvents.details })
      .from(auditEvents)
      .where(eq(auditEvents.event, "organization.upload-limit-changed"))
      .orderBy(sql`${auditEvents.occurredAt} desc`)
      .limit(1);
    expect(audit.details).toEqual({ from: 100, to: 250 });
    expect((await getItem(db(), member.actor, { id: await newItem() })).maxUploadMegabytes).toBe(250);
    await save(100, changed.version);
    expect(await code(() => getSettings(db(), projectAdmin.actor))).toBe("forbidden");
  });
});

