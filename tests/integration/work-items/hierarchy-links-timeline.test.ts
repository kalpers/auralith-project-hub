import { randomUUID } from "node:crypto";

import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { getDatabase } from "@/db";
import { linkTypes, workItemLinks, workItems } from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import { getBoard } from "@/modules/boards/boards";
import type { Actor } from "@/modules/permissions/authorize";
import { projectHasTimeline } from "@/modules/projects/projects";
import { getBacklog } from "@/modules/sprints/sprints";
import { addChildToEpic, setItemEpic } from "@/modules/work-items/hierarchy";
import { MAX_LINKS, type BuiltInLinkType } from "@/modules/work-items/item-rules";
import { addItemLink, findLinkTargets, listItemLinks, removeItemLink } from "@/modules/work-items/links";
import { getTimeline, getTimelineRow, setItemDates } from "@/modules/work-items/timeline";
import type { TimelineView } from "@/modules/work-items/timeline-rules";
import { getItem, listItemHistory, updateItemField } from "@/modules/work-items/work-items";
import { moveCard } from "@/workflows/move-card";
import { planItems } from "@/workflows/plan-items";

import { actorFor, createUser } from "../../helpers/accounts";
import { createTestItem } from "../../helpers/items";
import { builtInTypeId, createProjectRow, createSbuRow, grantRole } from "../../helpers/projects";
import { runningSprint } from "../../helpers/sprints";

const db = () => getDatabase();

async function person() {
  const user = await createUser();
  return { user, actor: await actorFor(user) };
}

let admin: Awaited<ReturnType<typeof person>>;
/** Can see the restricted items made below. */
let member: Awaited<ReturnType<typeof person>>;
/** A member who can edit, but isn't in the restrictions. */
let other: Awaited<ReturnType<typeof person>>;
let viewer: Awaited<ReturnType<typeof person>>;
let sbuId: string;

beforeAll(async () => {
  admin = await person();
  member = await person();
  other = await person();
  viewer = await person();
  sbuId = (await createSbuRow([member.user, other.user], [admin.user])).id;
});

async function project(template: "scrum" | "kanban" | "basic" = "kanban") {
  const row = await createProjectRow(sbuId, admin.user, template);
  await grantRole(row.id, { type: "sbu", id: sbuId }, "member");
  await grantRole(row.id, { type: "user", id: viewer.user.id }, "viewer");
  return row;
}

const onlyMember = () => ({ userIds: [member.user.id], groupIds: [] });

async function epic(projectId: string, overrides: Parameters<typeof createTestItem>[2] = {}) {
  return createTestItem(member.actor, projectId, { itemTypeId: await builtInTypeId("epic"), ...overrides });
}

async function story(projectId: string, epicId: string | null, overrides: Parameters<typeof createTestItem>[2] = {}) {
  return createTestItem(member.actor, projectId, {
    itemTypeId: await builtInTypeId("story"),
    parentId: epicId,
    ...overrides,
  });
}

async function code(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
    return "done";
  } catch (error) {
    if (error instanceof AppError) return error.code;
    throw error;
  }
}

async function row(itemId: string) {
  const [found] = await db().select().from(workItems).where(eq(workItems.id, itemId));
  return found;
}

async function finish(itemId: string, projectKey: string) {
  const done = (await getBoard(db(), admin.actor, { projectKey, filters: [], cards: 100 })).columns.at(-1)!;
  await moveCard(db(), member.actor, {
    itemId,
    shownStatusId: (await row(itemId)).statusId,
    toStatusId: done.statuses[0].id,
    position: null,
    requestKey: randomUUID(),
  });
}

async function linkTypeId(organizationId: string, builtIn: BuiltInLinkType) {
  const [type] = await db()
    .select({ id: linkTypes.id })
    .from(linkTypes)
    .where(and(eq(linkTypes.organizationId, organizationId), eq(linkTypes.builtIn, builtIn)));
  return type.id;
}

const view = (change: Partial<TimelineView> = {}): TimelineView => ({
  zoom: "months",
  open: [],
  showDone: false,
  ...change,
});
const numberOf = (key: string) => Number(key.slice(key.lastIndexOf("-") + 1));

describe("hierarchy (6.1, Phase 9 D1 to D4)", () => {
  it("puts stories, tasks and bugs under an epic, and nothing else", async () => {
    const { id: projectId } = await project();
    const anEpic = await epic(projectId);
    const child = await story(projectId, anEpic.itemId);
    expect((await row(child.itemId)).parentId).toBe(anEpic.itemId);
    const history = await listItemHistory(db(), member.actor, child.itemId);
    expect(history).toContainEqual(expect.objectContaining({ field: "parent", from: null, to: anEpic.key }));

    const subtaskType = await builtInTypeId("subtask");
    const epicType = await builtInTypeId("epic");
    expect(
      await code(() => createTestItem(member.actor, projectId, { itemTypeId: subtaskType, parentId: anEpic.itemId })),
    ).toBe("validation_failed");
    expect(
      await code(() => createTestItem(member.actor, projectId, { itemTypeId: epicType, parentId: anEpic.itemId })),
    ).toBe("validation_failed");
    // A subtask stays under a story, and its epic is the story's.
    const subtask = await createTestItem(member.actor, projectId, { parentId: child.itemId });
    expect((await getItem(db(), member.actor, { id: subtask.itemId })).epic?.key).toBe(anEpic.key);
    // An epic in another project can't hold it.
    const elsewhere = await epic((await project()).id);
    expect(await code(() => story(projectId, elsewhere.itemId))).toBe("validation_failed");
  });

  it("keeps a type within its level, and epics out of sprints", async () => {
    const { id: projectId } = await project("scrum");
    const anEpic = await epic(projectId);
    const task = await createTestItem(member.actor, projectId);
    const shown = (await getItem(db(), member.actor, { id: task.itemId })).type.id;
    expect(
      await code(async () =>
        updateItemField(db(), member.actor, {
          itemId: task.itemId,
          field: "type",
          shown,
          value: await builtInTypeId("epic"),
        }),
      ),
    ).toBe("validation_failed");
    const sprintId = await runningSprint(admin.actor, projectId);
    expect(
      await code(() =>
        planItems(db(), member.actor, { itemIds: [anEpic.itemId], sprintId, position: null, requestKey: randomUUID() }),
      ),
    ).toBe("validation_failed");
  });

  it("sets, changes and clears an item's epic, with conflicts on what was shown", async () => {
    const { id: projectId } = await project();
    const first = await epic(projectId);
    const second = await epic(projectId);
    const item = await story(projectId, null);

    expect(await setItemEpic(db(), member.actor, { itemId: item.itemId, shownEpicId: null, epicId: first.itemId })).toEqual({
      outcome: "saved",
    });
    expect(
      await setItemEpic(db(), other.actor, { itemId: item.itemId, shownEpicId: null, epicId: second.itemId }),
    ).toEqual({ outcome: "conflict", current: first.itemId });
    await setItemEpic(db(), other.actor, { itemId: item.itemId, shownEpicId: first.itemId, epicId: second.itemId });
    await setItemEpic(db(), other.actor, { itemId: item.itemId, shownEpicId: second.itemId, epicId: null });
    expect((await row(item.itemId)).parentId).toBeNull();
    const parents = (await listItemHistory(db(), member.actor, item.itemId)).filter((entry) => entry.field === "parent");
    expect(parents.map((entry) => [entry.from, entry.to])).toEqual(
      expect.arrayContaining([
        [null, first.key],
        [first.key, second.key],
        [second.key, null],
      ]),
    );

    // Viewers can't, and only standard items have an epic here.
    expect(
      await code(() => setItemEpic(db(), viewer.actor, { itemId: item.itemId, shownEpicId: null, epicId: first.itemId })),
    ).toBe("forbidden");
    expect(
      await code(() => setItemEpic(db(), member.actor, { itemId: first.itemId, shownEpicId: null, epicId: second.itemId })),
    ).toBe("validation_failed");
  });

  it("never names a hidden epic: it shows as none, conflicts say none, and choosing one is not found", async () => {
    const { id: projectId } = await project();
    const hidden = await epic(projectId, { restriction: onlyMember() });
    const item = await story(projectId, hidden.itemId);

    const seen = await getItem(db(), other.actor, { id: item.itemId });
    expect(seen.epic).toBeNull();
    expect(seen.epics.map((choice) => choice.id)).not.toContain(hidden.itemId);
    expect(JSON.stringify(seen)).not.toContain(hidden.itemId);
    expect(await setItemEpic(db(), other.actor, { itemId: item.itemId, shownEpicId: randomUUID(), epicId: null })).toEqual({
      outcome: "conflict",
      current: null,
    });
    expect(
      (await listItemHistory(db(), other.actor, item.itemId)).some((entry) => entry.field === "parent"),
    ).toBe(false);

    const plain = await story(projectId, null);
    const hiddenCode = await code(() =>
      setItemEpic(db(), other.actor, { itemId: plain.itemId, shownEpicId: null, epicId: hidden.itemId }),
    );
    expect(hiddenCode).toBe("not_found");
    expect(
      await code(() => setItemEpic(db(), other.actor, { itemId: plain.itemId, shownEpicId: null, epicId: randomUUID() })),
    ).toBe(hiddenCode);
    // Even naming the epic it already has.
    expect(
      await code(() =>
        setItemEpic(db(), other.actor, { itemId: item.itemId, shownEpicId: null, epicId: hidden.itemId }),
      ),
    ).toBe("not_found");
  });

  it("adds an existing item to an epic by key from the epic", async () => {
    const row1 = await project();
    const anEpic = await epic(row1.id);
    const item = await story(row1.id, null);
    expect(
      await addChildToEpic(db(), other.actor, {
        epicId: anEpic.itemId,
        child: { projectKey: row1.key, number: numberOf(item.key) },
      }),
    ).toEqual({ key: item.key });
    expect((await row(item.itemId)).parentId).toBe(anEpic.itemId);

    const subtask = await createTestItem(member.actor, row1.id, { parentId: item.itemId });
    expect(
      await code(() => addChildToEpic(db(), other.actor, { epicId: anEpic.itemId, child: { id: subtask.itemId } })),
    ).toBe("validation_failed");
    const elsewhere = await createTestItem(member.actor, (await project()).id);
    expect(
      await code(() => addChildToEpic(db(), member.actor, { epicId: anEpic.itemId, child: { id: elsewhere.itemId } })),
    ).toBe("validation_failed");
    const hidden = await story(row1.id, null, { restriction: onlyMember() });
    expect(
      await code(() => addChildToEpic(db(), other.actor, { epicId: anEpic.itemId, child: { id: hidden.itemId } })),
    ).toBe("not_found");
  });
});

describe("epic progress and children (6.2, Phase 9 D5, D6)", () => {
  it("counts visible standard children by Done and by estimate, leaving out subtasks", async () => {
    const { id: projectId, key: projectKey } = await project();
    const anEpic = await epic(projectId);
    const a = await story(projectId, anEpic.itemId, { estimate: "3" });
    const b = await story(projectId, anEpic.itemId, { estimate: "5" });
    await story(projectId, anEpic.itemId);
    await story(projectId, anEpic.itemId, { estimate: "8", restriction: onlyMember() });
    await createTestItem(member.actor, projectId, { parentId: a.itemId, estimate: "13" });
    await finish(a.itemId, projectKey);

    const forMember = (await getItem(db(), member.actor, { id: anEpic.itemId })).children!;
    expect(forMember.progress).toEqual({ items: 4, done: 1, estimate: 16, doneEstimate: 3, unestimated: 1 });
    expect(forMember.total).toBe(4);
    const forOther = (await getItem(db(), other.actor, { id: anEpic.itemId })).children!;
    expect(forOther.progress).toEqual({ items: 3, done: 1, estimate: 8, doneEstimate: 3, unestimated: 1 });
    expect(forOther.rows.map((child) => child.id)).toContain(b.itemId);
    expect(forOther.rows).toHaveLength(3);
    // A standard item has no children list.
    expect((await getItem(db(), member.actor, { id: a.itemId })).children).toBeNull();
  });
});

describe("links (2.6, Phase 9 D7 to D12)", () => {
  it("links two items, reads from both ends, and records history on both", async () => {
    const row1 = await project();
    const row2 = await project();
    const a = await createTestItem(member.actor, row1.id);
    const b = await createTestItem(member.actor, row2.id);
    const blocks = await linkTypeId(row1.organizationId, "blocks");
    const versionOfB = (await row(b.itemId)).version;

    expect(
      await addItemLink(db(), other.actor, { itemId: a.itemId, linkTypeId: blocks, otherItemId: b.itemId, outward: true }),
    ).toEqual({ outcome: "linked" });
    expect(
      await addItemLink(db(), other.actor, { itemId: b.itemId, linkTypeId: blocks, otherItemId: a.itemId, outward: false }),
    ).toEqual({ outcome: "exists" });

    const fromA = await listItemLinks(db(), viewer.actor, a.itemId);
    expect(fromA.mayEdit).toBe(false);
    expect(fromA.links.map((link) => [link.phrase, link.item.key, link.blocks])).toEqual([["blocks", b.key, true]]);
    const fromB = await listItemLinks(db(), other.actor, b.itemId);
    expect(fromB.links.map((link) => [link.phrase, link.item.key])).toEqual([["is blocked by", a.key]]);
    expect(fromB.types.map((type) => type.builtIn)).toEqual(["blocks", "relates", "duplicates", "clones"]);

    expect(await listItemHistory(db(), member.actor, a.itemId)).toContainEqual(
      expect.objectContaining({ field: "link", from: null, to: `blocks ${b.key}` }),
    );
    expect(await listItemHistory(db(), member.actor, b.itemId)).toContainEqual(
      expect.objectContaining({ field: "link", from: null, to: `is blocked by ${a.key}` }),
    );
    // Only the item the link was made from counts as edited.
    expect((await row(b.itemId)).version).toBe(versionOfB);

    await removeItemLink(db(), other.actor, { itemId: b.itemId, linkId: fromB.links[0].id });
    expect((await listItemLinks(db(), member.actor, a.itemId)).links).toEqual([]);
    expect(await listItemHistory(db(), member.actor, a.itemId)).toContainEqual(
      expect.objectContaining({ field: "link", from: `blocks ${b.key}`, to: null }),
    );
    expect(await code(() => removeItemLink(db(), other.actor, { itemId: b.itemId, linkId: fromB.links[0].id }))).toBe(
      "not_found",
    );
  });

  it("stores a symmetric link once whichever end makes it, and refuses a link to itself", async () => {
    const row1 = await project();
    const a = await createTestItem(member.actor, row1.id);
    const b = await createTestItem(member.actor, row1.id);
    const relates = await linkTypeId(row1.organizationId, "relates");
    await addItemLink(db(), member.actor, { itemId: b.itemId, linkTypeId: relates, otherItemId: a.itemId, outward: true });
    expect(
      await addItemLink(db(), member.actor, { itemId: a.itemId, linkTypeId: relates, otherItemId: b.itemId, outward: true }),
    ).toEqual({ outcome: "exists" });
    expect((await listItemLinks(db(), member.actor, a.itemId)).links.map((link) => link.phrase)).toEqual(["relates to"]);
    expect(
      await code(() =>
        addItemLink(db(), member.actor, { itemId: a.itemId, linkTypeId: relates, otherItemId: a.itemId, outward: true }),
      ),
    ).toBe("validation_failed");
    expect(
      await code(() =>
        addItemLink(db(), member.actor, { itemId: a.itemId, linkTypeId: randomUUID(), otherItemId: b.itemId, outward: true }),
      ),
    ).toBe("validation_failed");
    expect(
      await code(() =>
        addItemLink(db(), viewer.actor, { itemId: a.itemId, linkTypeId: relates, otherItemId: b.itemId, outward: true }),
      ),
    ).toBe("forbidden");
  });

  it("leaves out a link, history row and search result whose other end is hidden", async () => {
    const row1 = await project();
    const a = await createTestItem(member.actor, row1.id, { summary: "Linked findable alpha" });
    const hidden = await createTestItem(member.actor, row1.id, {
      summary: "Linked findable hidden",
      restriction: onlyMember(),
    });
    const blocks = await linkTypeId(row1.organizationId, "blocks");
    await addItemLink(db(), member.actor, { itemId: a.itemId, linkTypeId: blocks, otherItemId: hidden.itemId, outward: true });
    const [stored] = await db().select().from(workItemLinks).where(eq(workItemLinks.sourceItemId, a.itemId));

    expect((await listItemLinks(db(), member.actor, a.itemId)).links).toHaveLength(1);
    const seen = await listItemLinks(db(), other.actor, a.itemId);
    expect(seen.links).toEqual([]);
    const history = await listItemHistory(db(), other.actor, a.itemId);
    expect(history.some((entry) => entry.field === "link")).toBe(false);
    expect(JSON.stringify(history)).not.toContain(hidden.key);

    const found = await findLinkTargets(db(), other.actor, { itemId: a.itemId, query: "Linked findable" });
    expect(found.map((item) => item.id)).not.toContain(hidden.itemId);
    expect(found.map((item) => item.id)).not.toContain(a.itemId);
    const byKey = await findLinkTargets(db(), member.actor, { itemId: a.itemId, query: hidden.key });
    expect(byKey[0]?.id).toBe(hidden.itemId);
    expect(await findLinkTargets(db(), other.actor, { itemId: a.itemId, query: hidden.key })).toEqual([]);

    const toHidden = await code(() =>
      addItemLink(db(), other.actor, { itemId: a.itemId, linkTypeId: blocks, otherItemId: hidden.itemId, outward: false }),
    );
    expect(toHidden).toBe("not_found");
    expect(
      await code(() =>
        addItemLink(db(), other.actor, { itemId: a.itemId, linkTypeId: blocks, otherItemId: randomUUID(), outward: false }),
      ),
    ).toBe(toHidden);
    expect(await code(() => removeItemLink(db(), other.actor, { itemId: a.itemId, linkId: stored.id }))).toBe(toHidden);
    expect(await code(() => removeItemLink(db(), other.actor, { itemId: a.itemId, linkId: randomUUID() }))).toBe(toHidden);
  });

  it(`refuses a link past ${MAX_LINKS} on either end, hidden ones counted`, async () => {
    const row1 = await project();
    const crowded = await createTestItem(member.actor, row1.id);
    const fresh = await createTestItem(member.actor, row1.id);
    const partners = await Promise.all(
      Array.from({ length: MAX_LINKS / 4 }, () => createTestItem(member.actor, row1.id, { restriction: onlyMember() })),
    );
    const types = await Promise.all(
      (["blocks", "relates", "duplicates", "clones"] as const).map((key) => linkTypeId(row1.organizationId, key)),
    );
    await db()
      .insert(workItemLinks)
      .values(
        partners.flatMap((partner) =>
          types.map((typeId) => ({
            organizationId: row1.organizationId,
            linkTypeId: typeId,
            ...(crowded.itemId < partner.itemId
              ? { sourceItemId: crowded.itemId, targetItemId: partner.itemId }
              : { sourceItemId: partner.itemId, targetItemId: crowded.itemId }),
            createdByUserId: member.user.id,
          })),
        ),
      );
    expect(
      await addItemLink(db(), other.actor, {
        itemId: fresh.itemId,
        linkTypeId: types[0],
        otherItemId: crowded.itemId,
        outward: true,
      }),
    ).toEqual({ outcome: "too-many" });
    expect((await listItemLinks(db(), other.actor, crowded.itemId)).links).toEqual([]);
  });
});

describe("start and due dates (Phase 9 C1, D15, D20)", () => {
  it("keeps the start on or before the due date, field by field and together", async () => {
    const { id: projectId } = await project();
    const item = await createTestItem(member.actor, projectId, { startDate: "2027-01-10", dueDate: "2027-01-20" });
    expect(
      await code(() =>
        createTestItem(member.actor, projectId, { startDate: "2027-02-01", dueDate: "2027-01-20" }),
      ),
    ).toBe("validation_failed");
    expect(
      await code(() =>
        updateItemField(db(), member.actor, {
          itemId: item.itemId,
          field: "startDate",
          shown: "2027-01-10",
          value: "2027-01-21",
        }),
      ),
    ).toBe("validation_failed");
    await updateItemField(db(), member.actor, {
      itemId: item.itemId,
      field: "startDate",
      shown: "2027-01-10",
      value: "2027-01-12",
    });

    const shown = { startDate: "2027-01-12", dueDate: "2027-01-20" };
    expect(
      await setItemDates(db(), member.actor, {
        itemId: item.itemId,
        shown: { startDate: "2027-01-10", dueDate: "2027-01-20" },
        startDate: "2027-01-15",
        dueDate: "2027-01-25",
      }),
    ).toEqual({ outcome: "conflict", current: shown });
    expect(
      await code(() =>
        setItemDates(db(), member.actor, { itemId: item.itemId, shown, startDate: "2027-01-26", dueDate: "2027-01-25" }),
      ),
    ).toBe("validation_failed");
    expect(
      await setItemDates(db(), member.actor, {
        itemId: item.itemId,
        shown,
        startDate: "2027-01-15",
        dueDate: "2027-01-25",
      }),
    ).toEqual({ outcome: "saved" });
    expect(await row(item.itemId)).toMatchObject({ startDate: "2027-01-15", dueDate: "2027-01-25" });
    const history = await listItemHistory(db(), member.actor, item.itemId);
    expect(history).toContainEqual(expect.objectContaining({ field: "startDate", from: "2027-01-12", to: "2027-01-15" }));
    expect(history).toContainEqual(expect.objectContaining({ field: "dueDate", from: "2027-01-20", to: "2027-01-25" }));
    expect(
      await code(() =>
        setItemDates(db(), viewer.actor, {
          itemId: item.itemId,
          shown: { startDate: "2027-01-15", dueDate: "2027-01-25" },
          startDate: null,
          dueDate: null,
        }),
      ),
    ).toBe("forbidden");
  });
});

describe("timeline (6.3, 6.4, Phase 9 D13 to D16, D21)", () => {
  it("shows visible epics, expanded children, progress and blocking lines between rows", async () => {
    const row1 = await project();
    const first = await epic(row1.id, { startDate: "2027-01-01", dueDate: "2027-03-31" });
    const second = await epic(row1.id);
    const doneEpic = await epic(row1.id);
    const hiddenEpic = await epic(row1.id, { restriction: onlyMember() });
    await finish(doneEpic.itemId, row1.key);
    const a = await story(row1.id, first.itemId, { startDate: "2027-01-05", dueDate: "2027-01-20" });
    const b = await story(row1.id, first.itemId, { dueDate: "2027-01-15" });
    const hidden = await story(row1.id, first.itemId, { restriction: onlyMember() });
    const c = await story(row1.id, second.itemId);
    const blocks = await linkTypeId(row1.organizationId, "blocks");
    await addItemLink(db(), member.actor, { itemId: a.itemId, linkTypeId: blocks, otherItemId: b.itemId, outward: true });
    await addItemLink(db(), member.actor, { itemId: a.itemId, linkTypeId: blocks, otherItemId: c.itemId, outward: true });
    await addItemLink(db(), member.actor, { itemId: a.itemId, linkTypeId: blocks, otherItemId: hidden.itemId, outward: true });

    const closed = await getTimeline(db(), other.actor, { projectKey: row1.key, view: view() });
    expect(closed.epics.map((epicRow) => epicRow.key)).toEqual([first.key, second.key]);
    expect(closed.children).toEqual([]);
    expect(closed.epics[0]).toMatchObject({ startDate: "2027-01-01", dueDate: "2027-03-31", children: 2 });
    expect(closed.mayEdit).toBe(true);

    const withDone = await getTimeline(db(), other.actor, { projectKey: row1.key, view: view({ showDone: true }) });
    expect(withDone.epics.map((epicRow) => epicRow.key)).toEqual([first.key, second.key, doneEpic.key]);
    const forMember = await getTimeline(db(), member.actor, { projectKey: row1.key, view: view() });
    expect(forMember.epics.map((epicRow) => epicRow.key)).toContain(hiddenEpic.key);

    const open = await getTimeline(db(), other.actor, {
      projectKey: row1.key,
      view: view({ open: [numberOf(first.key)] }),
    });
    expect(open.children.map((child) => child.key)).toEqual([a.key, b.key]);
    expect(open.children.every((child) => child.epicId === first.itemId)).toBe(true);
    // C isn't shown (its epic is closed) and the hidden item never is.
    expect(open.dependencies).toEqual([{ from: a.itemId, to: b.itemId }]);
    expect(JSON.stringify(open)).not.toContain(hidden.itemId);
    expect(JSON.stringify(open)).not.toContain(hiddenEpic.itemId);

    // One row read again agrees with the full read, and is null when not shown.
    const one = await getTimelineRow(db(), other.actor, {
      projectKey: row1.key,
      view: view({ open: [numberOf(first.key)] }),
      itemId: b.itemId,
    });
    expect(one.row).toEqual(open.children[1]);
    expect(one.epic).toEqual(open.epics[0]);
    expect(one.dependencies).toEqual([{ from: a.itemId, to: b.itemId }]);
    const notShown = { row: null, epic: null, dependencies: [] };
    for (const itemId of [hidden.itemId, randomUUID(), c.itemId, hiddenEpic.itemId]) {
      expect(
        await getTimelineRow(db(), other.actor, {
          projectKey: row1.key,
          view: view({ open: [numberOf(first.key)] }),
          itemId,
        }),
      ).toEqual(notShown);
    }
    const forViewer = await getTimeline(db(), viewer.actor, { projectKey: row1.key, view: view() });
    expect(forViewer.mayEdit).toBe(false);
  });

  it("is offered to projects that use an epic type", async () => {
    const basic = await project("basic");
    const kanban = await project("kanban");
    expect(await projectHasTimeline(db(), member.actor, basic.key)).toBe(false);
    expect(await projectHasTimeline(db(), member.actor, kanban.key)).toBe(true);
    const stranger = await person();
    expect(await projectHasTimeline(db(), stranger.actor, kanban.key)).toBe(false);
  });
});

describe("epics on the board and backlog (Phase 9 D18, D19)", () => {
  it("shows a card's epic only when the reader can view it, with progress for lanes", async () => {
    const row1 = await project();
    const visible = await epic(row1.id);
    const hiddenEpic = await epic(row1.id, { restriction: onlyMember() });
    const a = await story(row1.id, visible.itemId);
    const b = await story(row1.id, hiddenEpic.itemId);
    const subtask = await createTestItem(member.actor, row1.id, { parentId: a.itemId });

    const board = await getBoard(db(), other.actor, { projectKey: row1.key, filters: [], cards: 100 });
    const cardOf = (id: string) => board.cards.find((card) => card.id === id)!;
    expect(board.cards.map((card) => card.id)).not.toContain(visible.itemId);
    expect(cardOf(a.itemId).epic).toMatchObject({ id: visible.itemId, key: visible.key });
    expect(cardOf(a.itemId).parentKey).toBeNull();
    expect(cardOf(subtask.itemId).epic?.key).toBe(visible.key);
    expect(cardOf(subtask.itemId).parentKey).toBe(a.key);
    expect(cardOf(b.itemId).epic).toBeNull();
    expect(board.epicProgress[visible.itemId]).toMatchObject({ items: 1, done: 0 });
    expect(JSON.stringify(board)).not.toContain(hiddenEpic.itemId);
  });

  it("filters the backlog by epic, with hidden epics counted as none", async () => {
    const row1 = await project("scrum");
    const visible = await epic(row1.id);
    const hiddenEpic = await epic(row1.id, { restriction: onlyMember() });
    const a = await story(row1.id, visible.itemId);
    const b = await story(row1.id, hiddenEpic.itemId);
    const c = await story(row1.id, null);
    const backlog = (actor: Actor, epicFilter?: number | "none") =>
      getBacklog(db(), actor, {
        projectKey: row1.key,
        view: { filters: [], text: "", rows: 100, epic: epicFilter },
      });
    const ids = async (actor: Actor, epicFilter?: number | "none") =>
      (await backlog(actor, epicFilter)).rows.map((backlogRow) => backlogRow.id).sort();

    expect(await ids(other.actor, numberOf(visible.key))).toEqual([a.itemId]);
    expect(await ids(other.actor, "none")).toEqual([b.itemId, c.itemId].sort());
    expect(await ids(other.actor, numberOf(hiddenEpic.key))).toEqual([]);
    expect(await ids(other.actor, 999999)).toEqual([]);
    expect(await ids(member.actor, numberOf(hiddenEpic.key))).toEqual([b.itemId]);
    expect(await ids(member.actor, "none")).toEqual([c.itemId]);

    const panel = (await backlog(other.actor)).epics;
    expect(panel.map((entry) => entry.key)).toEqual([visible.key]);
    expect(panel[0]).toMatchObject({ number: numberOf(visible.key), progress: { items: 1, done: 0 } });
    expect((await backlog(other.actor)).rows.find((backlogRow) => backlogRow.id === a.itemId)?.epic?.key).toBe(
      visible.key,
    );
  });
});
