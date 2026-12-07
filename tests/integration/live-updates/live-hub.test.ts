import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { getEnv } from "@/config/env";
import { getDatabase } from "@/db";
import { linkTypes, projects, userSessions } from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import { withTransaction } from "@/infrastructure/transactions/with-transaction";
import type { Actor } from "@/modules/permissions/authorize";
import { announceItemChange } from "@/modules/live-updates/live-events";
import { LiveHub, openLiveTopic, type LiveStream } from "@/modules/live-updates/live-hub";
import type { LiveMessage } from "@/modules/live-updates/live-rules";
import { removeSbuMember } from "@/modules/sbus/sbus";
import { createSprint } from "@/modules/sprints/sprints";
import { createComponent, createVersion, VERSION_MOVE_JOB } from "@/modules/releases/releases";
import { jobKinds } from "@/infrastructure/jobs/job-kinds";
import { runJobs } from "@/infrastructure/jobs/run-jobs";
import { releaseVersion } from "@/workflows/release-version";
import { setItemEpic } from "@/modules/work-items/hierarchy";
import { addItemLink } from "@/modules/work-items/links";
import { setItemRestriction } from "@/modules/work-items/restrictions";
import { updateItemField } from "@/modules/work-items/work-items";
import { getBoard, getBoardSettings, saveBoardSettings } from "@/modules/boards/boards";
import { addGadget, createDashboard } from "@/modules/dashboards/dashboards";
import { setItemFieldValue } from "@/modules/fields/field-values";
import { changeField, createField } from "@/modules/fields/fields";
import { setBoardCardFields, setProjectTypeFields } from "@/modules/fields/project-fields";
import { getWorkflow, publishWorkflow } from "@/modules/workflows/workflows";
import { moveCard } from "@/workflows/move-card";
import { transitionItem } from "@/workflows/transition-item";

import { actorFor, createUser } from "../../helpers/accounts";
import { createTestItem } from "../../helpers/items";
import { builtInTypeId, createProjectRow, createSbuRow, grantRole } from "../../helpers/projects";
import { planInto, startTestSprint } from "../../helpers/sprints";

const db = () => getDatabase();
let hub: LiveHub;

type Listener = { messages: LiveMessage[]; closed: boolean; stream: LiveStream };

function listen(actor: Actor, topic: LiveStream["topic"]): Listener {
  const listener: Listener = {
    messages: [],
    closed: false,
    stream: {
      userId: actor.userId,
      sessionId: actor.sessionId,
      topic,
      write: (text) => {
        if (listener.closed) throw new Error("closed");
        for (const line of text.split("\n")) {
          if (line.startsWith("data: ")) listener.messages.push(JSON.parse(line.slice(6)));
        }
      },
      end: () => {
        listener.closed = true;
      },
    },
  };
  hub.add(listener.stream);
  return listener;
}

async function eventually(check: () => boolean, what: string): Promise<void> {
  for (let waited = 0; waited < 5000; waited += 25) {
    if (check()) return;
    await delay(25);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

/** Long enough for a notice that was sent to have arrived. */
const settle = () => delay(400);

async function person(name?: string) {
  const user = await createUser({ name });
  return { user, actor: await actorFor(user) };
}

let admin: Awaited<ReturnType<typeof person>>;
let alice: Awaited<ReturnType<typeof person>>;
let bob: Awaited<ReturnType<typeof person>>;
let sbuId: string;
let projectId: string;

beforeAll(async () => {
  hub = new LiveHub(db(), getEnv().DATABASE_URL);
  await hub.start();
  admin = await person();
  alice = await person();
  bob = await person();
  sbuId = (await createSbuRow([alice.user, bob.user], [admin.user])).id;
  projectId = (await createProjectRow(sbuId, admin.user)).id;
  await grantRole(projectId, { type: "sbu", id: sbuId }, "member");
});
afterAll(() => hub.stop());

describe("opening a stream (D17)", () => {
  it("needs to view the project or item; hidden and missing look the same", async () => {
    const stranger = await person();
    const { itemId } = await createTestItem(alice.actor, projectId, {
      restriction: { userIds: [alice.user.id], groupIds: [] },
    });
    const refusal = async (request: Parameters<typeof openLiveTopic>[2], actor: Actor | null) => {
      try {
        await openLiveTopic(db(), actor, request);
        return "ok";
      } catch (error) {
        return error instanceof AppError ? error.code : "other";
      }
    };
    expect(await refusal({ projectId }, alice.actor)).toBe("ok");
    expect(await refusal({ itemId }, alice.actor)).toBe("ok");
    expect(await refusal({ projectId }, stranger.actor)).toBe("not_found");
    expect(await refusal({ projectId: randomUUID() }, stranger.actor)).toBe("not_found");
    expect(await refusal({ itemId }, bob.actor)).toBe("not_found");
    expect(await refusal({ itemId: randomUUID() }, bob.actor)).toBe("not_found");
    expect(await refusal({ projectId }, null)).toBe("unauthenticated");
  });

  it("limits each session to 10 streams (D19)", async () => {
    const reader = await person();
    const streams = Array.from({ length: 10 }, () =>
      listen(reader.actor, { kind: "project", projectId: randomUUID() }),
    );
    expect(() => listen(reader.actor, { kind: "project", projectId })).toThrow(AppError);
    expect(hub.hasRoom(reader.actor.sessionId)).toBe(false);
    expect(streams).toHaveLength(10);
  });
});

describe("delivering item changes (D17, D19)", () => {
  it("tells readers after commit, with IDs only, and says nothing for a rollback", async () => {
    const list = listen(bob.actor, { kind: "project", projectId });
    const { itemId } = await createTestItem(alice.actor, projectId);
    await eventually(() => list.messages.length > 0, "the create event");
    expect(list.messages).toEqual([{ type: "item.changed", itemId }]);

    list.messages.length = 0;
    await withTransaction(db(), async (tx) => {
      await announceItemChange(tx, { projectId, itemId, parentId: null, change: "updated" });
      await delay(300);
      // Not delivered while the transaction is open.
      expect(list.messages).toEqual([]);
    });
    await eventually(() => list.messages.length > 0, "the committed event");

    list.messages.length = 0;
    await expect(
      withTransaction(db(), async (tx) => {
        await announceItemChange(tx, { projectId, itemId, parentId: null, change: "updated" });
        throw new Error("roll back");
      }),
    ).rejects.toThrow("roll back");
    await settle();
    expect(list.messages).toEqual([]);
  });

  it("tells only readers who can view a restricted item, and the others to refresh once", async () => {
    const aliceList = listen(alice.actor, { kind: "project", projectId });
    const bobList = listen(bob.actor, { kind: "project", projectId });
    const { itemId } = await createTestItem(alice.actor, projectId, { summary: "Open" });
    await eventually(() => bobList.messages.length > 0, "the create");
    aliceList.messages.length = 0;
    bobList.messages.length = 0;

    await setItemRestriction(db(), alice.actor, {
      itemId,
      members: { userIds: [alice.user.id], groupIds: [] },
    });
    await eventually(() => bobList.messages.length > 0 && aliceList.messages.length > 0, "restriction");
    expect(bobList.messages).toEqual([{ type: "project.refresh" }]);
    expect(aliceList.messages).toEqual([{ type: "item.changed", itemId }]);

    bobList.messages.length = 0;
    await updateItemField(db(), alice.actor, { itemId, field: "summary", shown: "Open", value: "Hidden" });
    await eventually(() => aliceList.messages.length > 1, "the edit");
    await settle();
    expect(bobList.messages).toEqual([]);
    expect(bobList.closed).toBe(false);
  });

  it("closes an item screen whose reader is restricted out, and tells the parent's screen of subtasks", async () => {
    const parent = await createTestItem(alice.actor, projectId);
    // Its own creation notice must arrive before the screens open.
    await settle();
    const aliceScreen = listen(alice.actor, { kind: "item", projectId, itemId: parent.itemId });
    const bobScreen = listen(bob.actor, { kind: "item", projectId, itemId: parent.itemId });
    const subtask = await createTestItem(alice.actor, projectId, { parentId: parent.itemId });
    await eventually(() => bobScreen.messages.length > 0, "the subtask");
    expect(bobScreen.messages).toEqual([{ type: "item.changed", itemId: subtask.itemId }]);

    await setItemRestriction(db(), alice.actor, {
      itemId: parent.itemId,
      members: { userIds: [alice.user.id], groupIds: [] },
    });
    await eventually(() => bobScreen.closed, "Bob's screen to close");
    expect(bobScreen.messages.at(-1)).toEqual({ type: "access.lost" });
    expect(aliceScreen.closed).toBe(false);
  });
});

describe("closing streams when access ends (12.8, D18)", () => {
  it("closes a member's streams when they leave the SBU", async () => {
    const carol = await person();
    await import("@/db/schema").then(({ sbuMemberships }) =>
      db().insert(sbuMemberships).values({
        organizationId: carol.user.organizationId,
        sbuId,
        userId: carol.user.id,
      }),
    );
    const list = listen(carol.actor, { kind: "project", projectId });
    const other = listen(alice.actor, { kind: "project", projectId });
    await removeSbuMember(db(), admin.actor, { sbuId, userId: carol.user.id });
    await eventually(() => list.closed, "Carol's stream to close");
    expect(list.messages).toEqual([{ type: "access.lost" }]);
    expect(other.closed).toBe(false);
  });

  it("closes streams of an ended session", async () => {
    const dave = await person();
    await grantRole(projectId, { type: "user", id: dave.user.id }, "viewer");
    const list = listen(dave.actor, { kind: "project", projectId });
    await db()
      .update(userSessions)
      .set({ endedAt: new Date() })
      .where(eq(userSessions.id, dave.actor.sessionId));
    await eventually(() => list.closed, "the ended session's stream to close");
  });

  it("a full recheck closes streams even if a notice was missed", async () => {
    const erin = await person();
    const list = listen(erin.actor, { kind: "project", projectId: randomUUID() });
    await hub.recheckAll();
    expect(list.closed).toBe(true);
    expect(list.messages).toEqual([{ type: "access.lost" }]);
  });
});

describe("workflows (Phase 6 D17)", () => {
  it("tells readers of an item that it moved, and nothing to those who can't see it", async () => {
    const { itemId } = await createTestItem(alice.actor, projectId);
    const hidden = await createTestItem(alice.actor, projectId, {
      restriction: { userIds: [alice.user.id], groupIds: [] },
    });
    await settle();
    const screen = listen(bob.actor, { kind: "item", projectId, itemId });
    const list = listen(bob.actor, { kind: "project", projectId });
    const workflow = await getWorkflow(db(), admin.actor, { projectKey: await keyOf() });
    const [first, second] = workflow.published.statuses;
    for (const id of [itemId, hidden.itemId]) {
      await transitionItem(db(), alice.actor, {
        itemId: id,
        shownStatusId: first.id,
        toStatusId: second.id,
        resolutionId: null,
        requestKey: randomUUID(),
      });
    }
    await eventually(() => screen.messages.length > 0 && list.messages.length > 0, "the move");
    await settle();
    expect(screen.messages).toEqual([{ type: "item.changed", itemId }]);
    expect(list.messages).toEqual([{ type: "item.changed", itemId }]);
  });

  it("tells the project's open screens to refresh when a workflow is published, with no IDs", async () => {
    const { itemId } = await createTestItem(alice.actor, projectId);
    const hidden = await createTestItem(alice.actor, projectId, {
      restriction: { userIds: [alice.user.id], groupIds: [] },
    });
    // The creates' own events arrive first.
    await settle();
    const bobList = listen(bob.actor, { kind: "project", projectId });
    const bobScreen = listen(bob.actor, { kind: "item", projectId, itemId });
    const aliceHidden = listen(alice.actor, { kind: "item", projectId, itemId: hidden.itemId });
    // Opened before the restriction would close it; here Bob never could see it.
    const bobHidden = listen(bob.actor, { kind: "item", projectId, itemId: hidden.itemId });
    const elsewhere = listen(bob.actor, { kind: "project", projectId: randomUUID() });

    const workflow = await getWorkflow(db(), admin.actor, { projectKey: await keyOf() });
    await publishWorkflow(db(), admin.actor, {
      projectId,
      expectedVersion: workflow.version,
      definition: { ...workflow.published, statuses: workflow.published.statuses.map((s, i) => (i === 0 ? { ...s, name: `${s.name} now` } : s)) },
      moves: {},
    });
    await eventually(
      () => bobList.messages.length > 0 && bobScreen.messages.length > 0 && aliceHidden.messages.length > 0,
      "the refresh",
    );
    await settle();
    for (const listener of [bobList, bobScreen, aliceHidden]) {
      expect(listener.messages).toEqual([{ type: "project.refresh" }]);
    }
    expect(bobHidden.messages.filter((m) => m.type === "project.refresh")).toEqual([]);
    expect(elsewhere.messages).toEqual([]);
  });
});

describe("boards (Phase 7 D20)", () => {
  it("tells readers who can view a card that it moved or changed place, and no one else", async () => {
    const a = await createTestItem(alice.actor, projectId);
    const b = await createTestItem(alice.actor, projectId);
    const hidden = await createTestItem(alice.actor, projectId, {
      restriction: { userIds: [alice.user.id], groupIds: [] },
    });
    await settle();
    const bobBoard = listen(bob.actor, { kind: "project", projectId });
    const view = await getBoard(db(), alice.actor, { projectKey: await keyOf(), filters: [], cards: 100 });
    const doing = view.columns[2].statuses[0].id;
    const backlog = view.columns[0].statuses[0].id;
    // A move to another column, a change of place, and a move of a card Bob can't see.
    await moveCard(db(), alice.actor, {
      itemId: a.itemId,
      shownStatusId: backlog,
      toStatusId: doing,
      position: null,
      requestKey: randomUUID(),
    });
    await moveCard(db(), alice.actor, {
      itemId: b.itemId,
      shownStatusId: backlog,
      toStatusId: null,
      position: { afterItemId: a.itemId },
      requestKey: randomUUID(),
    });
    await moveCard(db(), alice.actor, {
      itemId: hidden.itemId,
      shownStatusId: backlog,
      toStatusId: doing,
      position: null,
      requestKey: randomUUID(),
    });
    await eventually(() => bobBoard.messages.length >= 2, "the moves");
    await settle();
    // Each event's access is checked on its own before delivery, so either may arrive first.
    expect(bobBoard.messages).toHaveLength(2);
    expect(bobBoard.messages).toEqual(
      expect.arrayContaining([
        { type: "item.changed", itemId: a.itemId },
        { type: "item.changed", itemId: b.itemId },
      ]),
    );
  });

  it("tells the project's open screens to refresh when the board's settings change, with no IDs", async () => {
    await settle();
    const bobBoard = listen(bob.actor, { kind: "project", projectId });
    const elsewhere = listen(bob.actor, { kind: "project", projectId: randomUUID() });
    const settings = await getBoardSettings(db(), admin.actor, { projectKey: await keyOf() });
    await saveBoardSettings(db(), admin.actor, {
      projectId,
      expectedVersion: settings.board.version,
      settings: {
        columns: settings.columns.map((c, i) => (i === 0 ? { ...c, name: `${c.name} now` } : c)),
        hideDoneAfterDays: settings.board.hideDoneAfterDays,
      },
    });
    await eventually(() => bobBoard.messages.length > 0, "the refresh");
    await settle();
    expect(bobBoard.messages).toEqual([{ type: "project.refresh" }]);
    expect(elsewhere.messages).toEqual([]);
  });
});

describe("sprints (Phase 8 D18)", () => {
  it("tells open screens to refresh when sprints change, and readers of a planned item that it changed", async () => {
    await settle();
    const bobBacklog = listen(bob.actor, { kind: "project", projectId });
    const { sprintId } = await createSprint(db(), admin.actor, { projectId, name: null });
    await eventually(() => bobBacklog.messages.length > 0, "the refresh");
    await settle();
    expect(bobBacklog.messages).toEqual([{ type: "project.refresh" }]);

    const item = await createTestItem(alice.actor, projectId);
    const hidden = await createTestItem(alice.actor, projectId, {
      restriction: { userIds: [alice.user.id], groupIds: [] },
    });
    await settle();
    bobBacklog.messages.length = 0;
    const aliceBacklog = listen(alice.actor, { kind: "project", projectId });
    await planInto(alice.actor, sprintId, [item.itemId, hidden.itemId]);
    await eventually(() => aliceBacklog.messages.length >= 2, "both changes");
    await settle();
    expect(aliceBacklog.messages).toEqual(
      expect.arrayContaining([
        { type: "item.changed", itemId: item.itemId },
        { type: "item.changed", itemId: hidden.itemId },
      ]),
    );
    // Bob hears of the item he can see, and only a refresh for the one he can't.
    expect(bobBacklog.messages).toContainEqual({ type: "item.changed", itemId: item.itemId });
    expect(JSON.stringify(bobBacklog.messages)).not.toContain(hidden.itemId);

    bobBacklog.messages.length = 0;
    await startTestSprint(admin.actor, sprintId);
    await eventually(() => bobBacklog.messages.length > 0, "the refresh");
    await settle();
    expect(bobBacklog.messages).toEqual([{ type: "project.refresh" }]);
  });
});

describe("hierarchy and links (Phase 9 D21)", () => {
  /** A member of the project with a session of their own, so earlier tests' streams don't count. */
  async function reader() {
    const fresh = await person();
    await grantRole(projectId, { type: "user", id: fresh.user.id }, "member");
    return fresh;
  }

  it("tells an epic's screens of children joining and leaving, and nothing of hidden ones", async () => {
    const epicType = await builtInTypeId("epic");
    const storyType = await builtInTypeId("story");
    const first = await createTestItem(alice.actor, projectId, { itemTypeId: epicType });
    const second = await createTestItem(alice.actor, projectId, { itemTypeId: epicType });
    const item = await createTestItem(alice.actor, projectId, { itemTypeId: storyType });
    const hidden = await createTestItem(alice.actor, projectId, {
      itemTypeId: storyType,
      restriction: { userIds: [alice.user.id], groupIds: [] },
    });
    await settle();
    const carol = await reader();
    const carolFirst = listen(carol.actor, { kind: "item", projectId, itemId: first.itemId });
    const carolSecond = listen(carol.actor, { kind: "item", projectId, itemId: second.itemId });

    await setItemEpic(db(), alice.actor, { itemId: item.itemId, shownEpicId: null, epicId: first.itemId });
    await eventually(() => carolFirst.messages.length > 0, "joining");
    expect(carolFirst.messages).toEqual([{ type: "item.changed", itemId: item.itemId }]);

    carolFirst.messages.length = 0;
    await setItemEpic(db(), alice.actor, { itemId: item.itemId, shownEpicId: first.itemId, epicId: second.itemId });
    await eventually(() => carolFirst.messages.length > 0 && carolSecond.messages.length > 0, "moving");
    expect(carolFirst.messages).toEqual([{ type: "item.changed", itemId: item.itemId }]);
    expect(carolSecond.messages).toEqual([{ type: "item.changed", itemId: item.itemId }]);

    carolFirst.messages.length = 0;
    carolSecond.messages.length = 0;
    await setItemEpic(db(), alice.actor, { itemId: hidden.itemId, shownEpicId: null, epicId: first.itemId });
    await settle();
    expect(carolFirst.messages).toEqual([]);
    expect(carolFirst.closed).toBe(false);
  });

  it("tells readers of both ends of a link, and nothing of an end they can't view", async () => {
    const item = await createTestItem(alice.actor, projectId);
    const hidden = await createTestItem(alice.actor, projectId, {
      restriction: { userIds: [alice.user.id], groupIds: [] },
    });
    await settle();
    const carol = await reader();
    const carolList = listen(carol.actor, { kind: "project", projectId });
    const aliceList = listen((await actorFor(alice.user)), { kind: "project", projectId });
    const [blocks] = await db().select({ id: linkTypes.id }).from(linkTypes).where(and(eq(linkTypes.builtIn, "blocks"), eq(linkTypes.organizationId, alice.user.organizationId)));
    await addItemLink(db(), alice.actor, {
      itemId: item.itemId,
      linkTypeId: blocks.id,
      otherItemId: hidden.itemId,
      outward: true,
    });
    await eventually(() => aliceList.messages.length >= 2 && carolList.messages.length > 0, "the link");
    await settle();
    expect(aliceList.messages).toEqual(
      expect.arrayContaining([
        { type: "item.changed", itemId: item.itemId },
        { type: "item.changed", itemId: hidden.itemId },
      ]),
    );
    expect(carolList.messages).toEqual([{ type: "item.changed", itemId: item.itemId }]);
  });

  it("tells the screen of a linked item when the other end is restricted, by its own ID", async () => {
    const item = await createTestItem(alice.actor, projectId);
    const linked = await createTestItem(alice.actor, projectId);
    const [relates] = await db()
      .select({ id: linkTypes.id })
      .from(linkTypes)
      .where(and(eq(linkTypes.builtIn, "relates"), eq(linkTypes.organizationId, alice.user.organizationId)));
    await addItemLink(db(), alice.actor, { itemId: item.itemId, linkTypeId: relates.id, otherItemId: linked.itemId, outward: true });
    await settle();
    const carol = await reader();
    const screen = listen(carol.actor, { kind: "item", projectId, itemId: item.itemId });
    await setItemRestriction(db(), alice.actor, {
      itemId: linked.itemId,
      members: { userIds: [alice.user.id], groupIds: [] },
    });
    await eventually(() => screen.messages.length > 0, "the linked item's notice");
    await settle();
    expect(screen.messages).toEqual([{ type: "item.changed", itemId: item.itemId }]);
  });
});

async function keyOf(): Promise<string> {
  const [row] = await db().select({ key: projects.key }).from(projects).where(eq(projects.id, projectId));
  return row.key;
}

describe("custom fields (Phase 10 D19)", () => {
  it("tells readers of an item that a value changed, and nothing to those who can't see it", async () => {
    await settle();
    const organizationAdmin = await createUser({ admin: true });
    const orgActor = await actorFor(organizationAdmin);
    const { fieldId } = await createField(db(), orgActor, { name: `Live ${randomUUID().slice(0, 8)}`, type: "short-text", help: "" });
    const taskType = await builtInTypeId("task");
    // Fresh sessions, as earlier tests used up these people's streams.
    const bobActor = await actorFor(bob.user);
    const aliceActor = await actorFor(alice.user);
    const projectList = listen(bobActor, { kind: "project", projectId });
    const elsewhere = listen(bobActor, { kind: "project", projectId: randomUUID() });
    await setProjectTypeFields(db(), admin.actor, {
      projectId,
      itemTypeId: taskType,
      shown: [],
      fields: [{ fieldId, required: false }],
    });
    await eventually(() => projectList.messages.length > 0, "the setup refresh");
    await settle();
    expect(projectList.messages).toEqual([{ type: "project.refresh" }]);

    const open = await createTestItem(alice.actor, projectId);
    const hidden = await createTestItem(alice.actor, projectId, {
      restriction: { userIds: [alice.user.id], groupIds: [] },
    });
    await eventually(() => projectList.messages.length > 1, "the create");
    await settle();
    const aliceList = listen(aliceActor, { kind: "project", projectId });
    projectList.messages.length = 0;
    await setItemFieldValue(db(), alice.actor, { itemId: open.itemId, fieldId, shown: null, value: "Seen" });
    await setItemFieldValue(db(), alice.actor, { itemId: hidden.itemId, fieldId, shown: null, value: "Unseen" });
    await eventually(() => aliceList.messages.length > 1, "both changes");
    await settle();
    // Each event's access is checked on its own before delivery, so either may arrive first.
    expect(aliceList.messages).toHaveLength(2);
    expect(aliceList.messages).toEqual(
      expect.arrayContaining([
        { type: "item.changed", itemId: open.itemId },
        { type: "item.changed", itemId: hidden.itemId },
      ]),
    );
    expect(projectList.messages).toEqual([{ type: "item.changed", itemId: open.itemId }]);

    // Renaming the field refreshes every project using it, and card fields refresh the board.
    projectList.messages.length = 0;
    await changeField(db(), orgActor, { fieldId, name: `Live ${randomUUID().slice(0, 8)}`, help: "", expectedVersion: 1 });
    await eventually(() => projectList.messages.length > 0, "the rename refresh");
    await setBoardCardFields(db(), admin.actor, { projectId, shown: [], fieldIds: [fieldId] });
    await eventually(() => projectList.messages.length > 1, "the card fields refresh");
    await settle();
    expect(projectList.messages).toEqual([{ type: "project.refresh" }, { type: "project.refresh" }]);
    // A stream on a project nobody can see may be closed by a recheck, but hears nothing of these.
    expect(elsewhere.messages.filter((message) => message.type !== "access.lost")).toEqual([]);
    expect(JSON.stringify(aliceList.messages)).not.toContain("Seen");
  });
});

describe("releases and components (Phase 15 D21)", () => {
  it("tells open screens to refresh when versions or components change, and readers of moved items, with IDs only", async () => {
    // A fresh reader, so earlier tests' streams don't count toward the session's limit.
    const reader = await person();
    await grantRole(projectId, { type: "user", id: reader.user.id }, "member");
    await settle();
    const bobList = listen(reader.actor, { kind: "project", projectId });
    const details = { description: "", startDate: null, releaseDate: null };
    const { versionId: from } = await createVersion(db(), admin.actor, { projectId, details: { name: `Live ${randomUUID().slice(0, 6)}`, ...details } });
    const { versionId: to } = await createVersion(db(), admin.actor, { projectId, details: { name: `Live ${randomUUID().slice(0, 6)}`, ...details } });
    await createComponent(db(), admin.actor, { projectId, details: { name: `Live ${randomUUID().slice(0, 6)}`, description: "", defaultAssigneeUserId: null } });
    await eventually(() => bobList.messages.length >= 3, "the refreshes");
    await settle();
    expect(bobList.messages).toEqual([{ type: "project.refresh" }, { type: "project.refresh" }, { type: "project.refresh" }]);

    const item = await createTestItem(alice.actor, projectId, { fixVersions: [from] });
    const hidden = await createTestItem(alice.actor, projectId, {
      fixVersions: [from],
      restriction: { userIds: [alice.user.id], groupIds: [] },
    });
    await settle();
    bobList.messages.length = 0;
    const bobScreen = listen(reader.actor, { kind: "item", projectId, itemId: item.itemId });
    const bobHidden = listen(reader.actor, { kind: "item", projectId, itemId: hidden.itemId });
    await releaseVersion(db(), admin.actor, { versionId: from, expectedVersion: 1, releaseDate: "2026-12-01", moveTo: to, requestKey: randomUUID() });
    await runJobs(db(), jobKinds, { kinds: [VERSION_MOVE_JOB], limit: 5, maxMilliseconds: 60_000, maxBatches: 100 });
    await eventually(() => bobScreen.messages.length > 0, "the move");
    await settle();
    expect(bobScreen.messages).toContainEqual({ type: "item.changed", itemId: item.itemId });
    expect(bobScreen.messages.every((m) => m.type === "project.refresh" || ("itemId" in m && m.itemId === item.itemId))).toBe(true);
    expect(bobHidden.messages.filter((m) => m.type === "item.changed")).toEqual([]);
    expect(bobList.messages).toEqual(expect.arrayContaining([{ type: "project.refresh" }, { type: "item.changed", itemId: item.itemId }]));
    expect(JSON.stringify(bobList.messages)).not.toContain(hidden.itemId);
  });
});

describe("dashboards (Phase 16 D30)", () => {
  it("tells only the owner's own user streams, after commit, with no content", async () => {
    const carol = await person();
    const dave = await person();
    const own = listen(carol.actor, await openLiveTopic(db(), carol.actor, { user: true }));
    const others = listen(dave.actor, await openLiveTopic(db(), dave.actor, { user: true }));
    const project = listen(dave.actor, { kind: "project", projectId });
    const dashboardId = await createDashboard(db(), carol.actor, { name: `Live ${randomUUID()}`, description: "", layout: 2 });
    await eventually(() => own.messages.length > 0, "the dashboard event");
    expect(own.messages).toEqual([{ type: "project.refresh" }]);
    await addGadget(db(), carol.actor, {
      dashboardId,
      type: "text-note",
      settings: { text: "Secret note words" },
      expectedVersion: 1,
    });
    await eventually(() => own.messages.length > 1, "the gadget event");
    await settle();
    expect(JSON.stringify(own.messages)).not.toContain("Secret");
    expect(others.messages).toEqual([]);
    expect(project.messages).toEqual([]);

    // A change that fails sends nothing.
    const before = own.messages.length;
    await expect(
      addGadget(db(), carol.actor, { dashboardId, type: "text-note", settings: { text: "x" }, expectedVersion: 1 }),
    ).rejects.toMatchObject({ code: "conflict" });
    await settle();
    expect(own.messages).toHaveLength(before);
  });

  it("opens a user stream only when signed in", async () => {
    await expect(openLiveTopic(db(), null, { user: true })).rejects.toMatchObject({ code: "unauthenticated" });
    expect(await openLiveTopic(db(), bob.actor, { user: true })).toEqual({ kind: "user", userId: bob.user.id });
  });
});
