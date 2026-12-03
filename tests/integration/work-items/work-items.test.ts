import { randomUUID } from "node:crypto";

import { and, eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { getDatabase } from "@/db";
import {
  accountNotices,
  auditEvents,
  itemAccessRequests,
  itemTypes,
  outboxEvents,
  projectItemTypes,
  projects,
  sbuMemberships,
  workItemHistory,
  workItems,
} from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import { withTransaction } from "@/infrastructure/transactions/with-transaction";
import { removeSbuMember } from "@/modules/sbus/sbus";
import type { Actor } from "@/modules/permissions/authorize";
import { getItemPermissions, itemFilter } from "@/modules/permissions/item-access";
import { createProject } from "@/modules/projects/projects";
import {
  dismissAccessRequest,
  grantAccessRequest,
  listProjectAccessRequests,
  requestItemAccess,
} from "@/modules/work-items/access-requests";
import {
  changeItemType,
  createItemType,
  getProjectItemTypes,
  listItemTypes,
  setProjectItemTypes,
} from "@/modules/work-items/item-types";
import {
  getItemRestriction,
  listRestrictedItems,
  removeRestrictionAsAdmin,
  setItemRestriction,
} from "@/modules/work-items/restrictions";
import {
  findAssignees,
  findProjectPeople,
  getCreateItemOptions,
  getItem,
  listItemHistory,
  listProjectItems,
  suggestLabels,
  updateItemField,
} from "@/modules/work-items/work-items";

import { actorFor, createUser } from "../../helpers/accounts";
import { createTestItem, paragraphDoc } from "../../helpers/items";
import {
  builtInTypeId,
  createGroupRow,
  createProjectRow,
  createSbuRow,
  grantRole,
  priorityId,
} from "../../helpers/projects";

const db = () => getDatabase();
const permissionsOn = (userId: string, itemId: string) =>
  withTransaction(db(), (tx) => getItemPermissions(tx, userId, itemId));

type Person = { user: Awaited<ReturnType<typeof createUser>>; actor: Actor };
async function person(options: Parameters<typeof createUser>[0] = {}): Promise<Person> {
  const user = await createUser(options);
  return { user, actor: await actorFor(user) };
}

async function code(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
    return "ok";
  } catch (error) {
    if (error instanceof AppError) return error.code;
    throw error;
  }
}

/** An SBU with an admin, two members and an SBU group; a project in it; and an outsider. */
async function world() {
  const admin = await person();
  const alice = await person({ name: "Alice Aster" });
  const bob = await person({ name: "Bob Birch" });
  const outsider = await person({ name: "Olive Out" });
  const sbu = await createSbuRow([alice.user, bob.user], [admin.user]);
  const team = await createGroupRow(sbu.id, [bob.user]);
  const project = await createProjectRow(sbu.id, admin.user);
  await grantRole(project.id, { type: "sbu", id: sbu.id }, "member");
  // Holding a role makes the group one anyone can put in a restriction (D23).
  await grantRole(project.id, { type: "group", id: team.id }, "member");
  return { admin, alice, bob, outsider, sbu, team, project };
}

let w: Awaited<ReturnType<typeof world>>;
beforeAll(async () => {
  w = await world();
});

describe("creating items (2.1 to 2.5, D3, D8, D16)", () => {
  it("numbers items in order per project, never reused, and records creation", async () => {
    const first = await createTestItem(w.alice.actor, w.project.id, { summary: "First" });
    const second = await createTestItem(w.alice.actor, w.project.id, { summary: "Second" });
    const a = Number(first.key.split("-")[1]);
    expect(second.key).toBe(`${w.project.key}-${a + 1}`);
    const item = await getItem(db(), w.alice.actor, { id: first.itemId });
    expect(item).toMatchObject({
      summary: "First",
      reporter: { id: w.alice.user.id },
      priority: { name: "Medium" },
      type: { name: "Task" },
      level: "standard",
    });
    const history = await listItemHistory(db(), w.alice.actor, first.itemId);
    expect(history.map((row) => row.field)).toEqual(["created"]);
  });

  it("gives simultaneous creates different numbers", async () => {
    const created = await Promise.all(
      Array.from({ length: 8 }, () => createTestItem(w.alice.actor, w.project.id)),
    );
    expect(new Set(created.map((item) => item.key)).size).toBe(8);
  });

  it("makes one item for a retried request, and refuses the key with other input", async () => {
    const requestKey = randomUUID();
    const once = await createTestItem(w.alice.actor, w.project.id, { summary: "Once", requestKey });
    const again = await createTestItem(w.alice.actor, w.project.id, { summary: "Once", requestKey });
    expect(again).toEqual(once);
    expect(
      await code(() =>
        createTestItem(w.alice.actor, w.project.id, { summary: "Different", requestKey }),
      ),
    ).toBe("conflict");
  });

  it("validates summary, labels, due date, description, type and priority", async () => {
    const bad: Parameters<typeof createTestItem>[2][] = [
      { summary: "  " },
      { labels: ["two words"] },
      { dueDate: "2027-02-30" },
      { description: { type: "doc", content: [{ type: "script" }] } },
      { itemTypeId: randomUUID() },
      { priorityId: randomUUID() },
      { itemTypeId: await builtInTypeId("subtask") },
    ];
    for (const overrides of bad) {
      expect(await code(() => createTestItem(w.alice.actor, w.project.id, overrides))).toBe(
        "validation_failed",
      );
    }
  });

  it("stores a description and labels, and refuses a type the project doesn't use", async () => {
    const created = await createTestItem(w.alice.actor, w.project.id, {
      description: paragraphDoc("Check the tide gauge."),
      labels: ["Field", "field", "survey"],
      dueDate: "2027-03-01",
    });
    const item = await getItem(db(), w.alice.actor, { id: created.itemId });
    expect(item.description).toEqual(paragraphDoc("Check the tide gauge."));
    expect(item.labels).toEqual(["Field", "survey"]);
    expect(item.dueDate).toBe("2027-03-01");

    const basic = await createProjectRow(w.sbu.id, w.admin.user, "basic");
    await grantRole(basic.id, { type: "sbu", id: w.sbu.id }, "member");
    expect(await code(() => createTestItem(w.alice.actor, basic.id))).toBe("ok");
    const epic = await builtInTypeId("epic");
    expect(await code(() => createTestItem(w.alice.actor, basic.id, { itemTypeId: epic }))).toBe(
      "validation_failed",
    );
  });

  it("puts subtasks under a standard item of the same project only", async () => {
    const parent = await createTestItem(w.alice.actor, w.project.id);
    const subtask = await createTestItem(w.alice.actor, w.project.id, { parentId: parent.itemId });
    const loaded = await getItem(db(), w.alice.actor, { id: parent.itemId });
    expect(loaded.subtasks.map((s) => s.key)).toEqual([subtask.key]);
    expect((await getItem(db(), w.alice.actor, { id: subtask.itemId })).parent?.key).toBe(
      parent.key,
    );
    // A subtask of a subtask, a standard type with a parent, and a parent in another project.
    expect(
      await code(() => createTestItem(w.alice.actor, w.project.id, { parentId: subtask.itemId })),
    ).toBe("validation_failed");
    const task = await builtInTypeId("task");
    expect(
      await code(() =>
        createTestItem(w.alice.actor, w.project.id, { parentId: parent.itemId, itemTypeId: task }),
      ),
    ).toBe("validation_failed");
    const other = await createProjectRow(w.sbu.id, w.admin.user);
    await grantRole(other.id, { type: "sbu", id: w.sbu.id }, "member");
    expect(
      await code(() => createTestItem(w.alice.actor, other.id, { parentId: parent.itemId })),
    ).toBe("validation_failed");
  });

  it("needs create, and assign to set an assignee", async () => {
    const viewer = await person();
    await grantRole(w.project.id, { type: "user", id: viewer.user.id }, "viewer");
    expect(await code(() => createTestItem(viewer.actor, w.project.id))).toBe("forbidden");
    expect(await code(() => createTestItem(w.outsider.actor, w.project.id))).toBe("not_found");
    // The assignee must hold "be assigned": a Viewer doesn't.
    expect(
      await code(() =>
        createTestItem(w.alice.actor, w.project.id, { assigneeUserId: viewer.user.id }),
      ),
    ).toBe("validation_failed");
    const assigned = await createTestItem(w.alice.actor, w.project.id, {
      assigneeUserId: w.bob.user.id,
    });
    expect((await getItem(db(), w.bob.actor, { id: assigned.itemId })).assignee?.id).toBe(
      w.bob.user.id,
    );
  });

  it("offers the create form's types and refuses a parent elsewhere", async () => {
    const options = await getCreateItemOptions(db(), w.alice.actor, { projectKey: w.project.key });
    expect(options.types.map((type) => type.name)).toEqual(["Epic", "Story", "Task", "Bug"]);
    expect(options.mayRestrict).toBe(true);
    const parent = await createTestItem(w.alice.actor, w.project.id);
    const forSubtask = await getCreateItemOptions(db(), w.alice.actor, {
      projectKey: w.project.key,
      parent: { id: parent.itemId },
    });
    expect(forSubtask.types.map((type) => type.name)).toEqual(["Subtask"]);
    expect(forSubtask.mayRestrict).toBe(false);
  });
});

describe("editing one field at a time (2.9, D15, D20)", () => {
  it("saves a field and records its history", async () => {
    const { itemId } = await createTestItem(w.alice.actor, w.project.id, { summary: "Before" });
    expect(
      await updateItemField(db(), w.alice.actor, {
        itemId,
        field: "summary",
        shown: "Before",
        value: "  After ",
      }),
    ).toEqual({ outcome: "saved" });
    const item = await getItem(db(), w.alice.actor, { id: itemId });
    expect(item.summary).toBe("After");
    expect(item.version).toBe(2);
    const [latest] = await listItemHistory(db(), w.alice.actor, itemId);
    expect(latest).toMatchObject({ field: "summary", from: "Before", to: "After" });
  });

  it("refuses a stale save to the same field with the current value, and keeps the other's", async () => {
    const { itemId } = await createTestItem(w.alice.actor, w.project.id, { summary: "Start" });
    await updateItemField(db(), w.bob.actor, {
      itemId,
      field: "summary",
      shown: "Start",
      value: "Bob's",
    });
    expect(
      await updateItemField(db(), w.alice.actor, {
        itemId,
        field: "summary",
        shown: "Start",
        value: "Alice's",
      }),
    ).toEqual({ outcome: "conflict", current: "Bob's" });
    expect((await getItem(db(), w.alice.actor, { id: itemId })).summary).toBe("Bob's");
  });

  it("saves different fields changed at the same time independently", async () => {
    const { itemId } = await createTestItem(w.alice.actor, w.project.id, { summary: "Same" });
    const high = await priorityId("High");
    const results = await Promise.all([
      updateItemField(db(), w.alice.actor, {
        itemId,
        field: "summary",
        shown: "Same",
        value: "New summary",
      }),
      updateItemField(db(), w.bob.actor, {
        itemId,
        field: "priority",
        shown: await priorityId("Medium"),
        value: high,
      }),
      updateItemField(db(), w.bob.actor, {
        itemId,
        field: "labels",
        shown: [],
        value: ["ops"],
      }),
    ]);
    expect(results).toEqual([{ outcome: "saved" }, { outcome: "saved" }, { outcome: "saved" }]);
    const item = await getItem(db(), w.alice.actor, { id: itemId });
    expect([item.summary, item.priority.name, item.labels]).toEqual(["New summary", "High", ["ops"]]);
  });

  it("edits every field, with history in names, and refuses bad values", async () => {
    const { itemId } = await createTestItem(w.alice.actor, w.project.id);
    const save = (field: Parameters<typeof updateItemField>[2]["field"], shown: unknown, value: unknown) =>
      updateItemField(db(), w.alice.actor, { itemId, field, shown, value });
    await save("description", null, paragraphDoc("Words"));
    await save("description", paragraphDoc("Words"), null);
    await save("type", await builtInTypeId("task"), await builtInTypeId("bug"));
    await save("assignee", null, w.bob.user.id);
    await save("dueDate", null, "2027-05-05");
    await save("labels", [], ["A", "b"]);
    const history = await listItemHistory(db(), w.alice.actor, itemId);
    const by = Object.fromEntries(history.map((row) => [row.field, row]));
    expect(by.type).toMatchObject({ from: "Task", to: "Bug" });
    expect(by.assignee).toMatchObject({ from: null, to: "Bob Birch" });
    expect(by.labels).toMatchObject({ from: [], to: ["A", "b"] });
    expect(history.filter((row) => row.field === "description").map((row) => row.to)).toEqual([
      null,
      paragraphDoc("Words"),
    ]);

    for (const [field, shown, value] of [
      ["summary", (await getItem(db(), w.alice.actor, { id: itemId })).summary, ""],
      ["type", await builtInTypeId("bug"), await builtInTypeId("subtask")],
      ["priority", await priorityId(), randomUUID()],
      ["assignee", w.bob.user.id, w.outsider.user.id],
      ["dueDate", "2027-05-05", "soon"],
      ["labels", ["A", "b"], ["bad label"]],
      ["description", null, { type: "doc", content: [{ type: "image" }] }],
    ] as const) {
      expect(await code(() => save(field, shown, value)), field).toBe("validation_failed");
    }
  });

  it("needs edit, or assign for the assignee", async () => {
    const viewer = await person();
    await grantRole(w.project.id, { type: "user", id: viewer.user.id }, "viewer");
    const { itemId } = await createTestItem(w.alice.actor, w.project.id, { summary: "Locked" });
    expect(
      await code(() =>
        updateItemField(db(), viewer.actor, { itemId, field: "summary", shown: "Locked", value: "x" }),
      ),
    ).toBe("forbidden");
    expect(
      await code(() =>
        updateItemField(db(), viewer.actor, { itemId, field: "assignee", shown: null, value: null }),
      ),
    ).toBe("forbidden");
    expect(
      await code(() =>
        updateItemField(db(), w.outsider.actor, { itemId, field: "summary", shown: "Locked", value: "x" }),
      ),
    ).toBe("not_found");
  });

  it("history can't be changed or removed by the runtime role", async () => {
    for (const statement of [
      sql`update work_item_history set field = 'summary'`,
      sql`delete from work_item_history`,
      sql`truncate work_item_history`,
    ]) {
      await expect(db().execute(statement)).rejects.toThrow();
    }
    const [{ rows }] = await db()
      .select({ rows: sql<number>`count(*)::int` })
      .from(workItemHistory);
    expect(rows).toBeGreaterThan(0);
  });
});

describe("restricted items (12.5, 12.6, D21 to D24)", () => {
  it("hides a restricted item from everyone not in it, everywhere, the same as a missing one", async () => {
    const restricted = await createTestItem(w.alice.actor, w.project.id, {
      summary: "Secret",
      restriction: { userIds: [w.alice.user.id], groupIds: [] },
    });
    const subtask = await createTestItem(w.alice.actor, w.project.id, {
      parentId: restricted.itemId,
    });
    const missing = randomUUID();
    for (const reader of [w.bob, w.admin]) {
      expect(await code(() => getItem(db(), reader.actor, { id: restricted.itemId }))).toBe(
        "not_found",
      );
      expect(await code(() => getItem(db(), reader.actor, { id: missing }))).toBe("not_found");
      // Subtasks follow their parent (12.5).
      expect(await code(() => getItem(db(), reader.actor, { id: subtask.itemId }))).toBe(
        "not_found",
      );
      const list = await listProjectItems(db(), reader.actor, {
        projectKey: w.project.key,
        sort: "key",
        descending: false,
        page: 1,
      });
      expect(list.items.map((item) => item.id)).not.toContain(restricted.itemId);
      expect(list.items.map((item) => item.id)).not.toContain(subtask.itemId);
    }
    expect((await getItem(db(), w.alice.actor, { id: subtask.itemId })).parent?.key).toBe(
      restricted.key,
    );
  });

  it("lets a group in only while the person is in its SBU (12.8)", async () => {
    const carol = await person({ name: "Carol Cove" });
    await db()
      .insert(sbuMemberships)
      .values({ organizationId: carol.user.organizationId, sbuId: w.sbu.id, userId: carol.user.id });
    const group = await createGroupRow(w.sbu.id, [carol.user, w.alice.user]);
    const { itemId } = await createTestItem(w.alice.actor, w.project.id, {
      restriction: { userIds: [], groupIds: [group.id] },
    });
    expect((await permissionsOn(carol.user.id, itemId)).has("items.edit")).toBe(
      true,
    );
    await removeSbuMember(db(), w.admin.actor, { sbuId: w.sbu.id, userId: carol.user.id });
    expect(await code(() => getItem(db(), carol.actor, { id: itemId }))).toBe("not_found");
  });

  it("refuses a restriction that leaves out its setter, or people outside the project", async () => {
    const { itemId } = await createTestItem(w.alice.actor, w.project.id);
    expect(
      await code(() =>
        setItemRestriction(db(), w.alice.actor, {
          itemId,
          members: { userIds: [w.bob.user.id], groupIds: [] },
        }),
      ),
    ).toBe("validation_failed");
    expect(
      await code(() =>
        setItemRestriction(db(), w.alice.actor, {
          itemId,
          members: { userIds: [w.alice.user.id, w.outsider.user.id], groupIds: [] },
        }),
      ),
    ).toBe("validation_failed");
    expect(
      await code(() =>
        setItemRestriction(db(), w.alice.actor, { itemId, members: { userIds: [], groupIds: [] } }),
      ),
    ).toBe("validation_failed");
    // Still visible to Bob: nothing was saved.
    expect(await code(() => getItem(db(), w.bob.actor, { id: itemId }))).toBe("ok");
  });

  it("refuses a group the setter isn't in when it would leave them out", async () => {
    const { itemId } = await createTestItem(w.alice.actor, w.project.id);
    // Bob is in the team; Alice isn't.
    expect(
      await code(() =>
        setItemRestriction(db(), w.alice.actor, {
          itemId,
          members: { userIds: [], groupIds: [w.team.id] },
        }),
      ),
    ).toBe("validation_failed");
    expect(await code(() => getItem(db(), w.alice.actor, { id: itemId }))).toBe("ok");
  });

  it("shows members to editors and lets them change and remove it", async () => {
    const { itemId } = await createTestItem(w.alice.actor, w.project.id);
    await setItemRestriction(db(), w.alice.actor, {
      itemId,
      members: { userIds: [w.alice.user.id], groupIds: [w.team.id] },
    });
    const restriction = await getItemRestriction(db(), w.bob.actor, itemId);
    expect(restriction.people.map((p) => p.name)).toEqual(["Alice Aster"]);
    expect(restriction.groups.map((g) => g.id)).toEqual([w.team.id]);
    await setItemRestriction(db(), w.bob.actor, { itemId, members: null });
    const events = await db()
      .select({ event: auditEvents.event, details: auditEvents.details })
      .from(auditEvents)
      .where(eq(auditEvents.targetId, itemId))
      .orderBy(auditEvents.occurredAt);
    expect(events.map((e) => e.event)).toEqual(["items.restricted", "items.restriction-removed"]);
    expect(events[0].details).toEqual({ userIds: [w.alice.user.id], groupIds: [w.team.id] });
    const history = await listItemHistory(db(), w.bob.actor, itemId);
    expect(history.filter((h) => h.field === "restriction").map((h) => [h.from, h.to])).toEqual([
      [true, false],
      [false, true],
    ]);
  });

  it("lets project admins list and remove restrictions without opening the item", async () => {
    const { itemId, key } = await createTestItem(w.alice.actor, w.project.id, {
      summary: "Admin can't read me",
      restriction: { userIds: [w.alice.user.id], groupIds: [] },
    });
    const listed = await listRestrictedItems(db(), w.admin.actor, w.project.id);
    const row = listed.find((entry) => entry.itemId === itemId)!;
    expect(row).toMatchObject({ key, reporterName: "Alice Aster" });
    expect(JSON.stringify(row)).not.toContain("Admin can't read me");
    expect(await code(() => listRestrictedItems(db(), w.bob.actor, w.project.id))).toBe("forbidden");

    await removeRestrictionAsAdmin(db(), w.admin.actor, {
      projectId: w.project.id,
      itemId,
      emailEnabled: true,
    });
    expect((await getItem(db(), w.bob.actor, { id: itemId })).summary).toBe("Admin can't read me");
    const notices = await db()
      .select({ kind: accountNotices.kind })
      .from(accountNotices)
      .where(eq(accountNotices.userId, w.alice.user.id));
    expect(notices.map((n) => n.kind)).toContain("item_restriction_removed");
    const [outbox] = await db()
      .select({ payload: outboxEvents.payload })
      .from(outboxEvents)
      .where(sql`${outboxEvents.payload}->>'kind' = 'item_restriction_removed'`);
    expect(outbox.payload).toEqual({ userId: w.alice.user.id, kind: "item_restriction_removed" });
    expect(
      await code(() =>
        removeRestrictionAsAdmin(db(), w.admin.actor, {
          projectId: w.project.id,
          itemId,
          emailEnabled: false,
        }),
      ),
    ).toBe("not_found");
  });

  it("refuses a restriction of its own on a subtask", async () => {
    const parent = await createTestItem(w.alice.actor, w.project.id);
    const subtask = await createTestItem(w.alice.actor, w.project.id, { parentId: parent.itemId });
    expect(
      await code(() =>
        setItemRestriction(db(), w.alice.actor, {
          itemId: subtask.itemId,
          members: { userIds: [w.alice.user.id], groupIds: [] },
        }),
      ),
    ).toBe("validation_failed");
  });

  it("list filters agree with single checks", async () => {
    const readers = [w.admin, w.alice, w.bob, w.outsider];
    const ids = (
      await db().select({ id: workItems.id }).from(workItems).where(eq(workItems.projectId, w.project.id))
    ).map((row) => row.id);
    for (const reader of readers) {
      const listed = new Set(
        (
          await db()
            .select({ id: workItems.id })
            .from(workItems)
            .where(and(eq(workItems.projectId, w.project.id), itemFilter(reader.user.id, "project.browse")))
        ).map((row) => row.id),
      );
      for (const id of ids) {
        const single = (await permissionsOn(reader.user.id, id)).has(
          "project.browse",
        );
        expect(listed.has(id), `${reader.user.name} ${id}`).toBe(single);
      }
    }
  });
});

describe("pickers and suggestions (D5, D6, D7)", () => {
  it("finds people in the project by name only, and assignees who can see the item", async () => {
    const people = await findProjectPeople(db(), w.alice.actor, {
      projectId: w.project.id,
      query: "bi",
    });
    expect(people).toEqual([{ id: w.bob.user.id, name: "Bob Birch" }]);
    expect(await findProjectPeople(db(), w.alice.actor, { projectId: w.project.id, query: "b" })).toEqual(
      [],
    );
    expect(
      await findProjectPeople(db(), w.alice.actor, { projectId: w.project.id, query: "olive" }),
    ).toEqual([]);

    const { itemId } = await createTestItem(w.alice.actor, w.project.id, {
      restriction: { userIds: [w.alice.user.id], groupIds: [] },
    });
    expect(
      await findAssignees(db(), w.alice.actor, { projectId: w.project.id, itemId, query: "bob" }),
    ).toEqual([]);
    expect(
      await findAssignees(db(), w.alice.actor, { projectId: w.project.id, query: "bob" }),
    ).toEqual([{ id: w.bob.user.id, name: "Bob Birch" }]);
  });

  it("suggests labels only from items the reader can view", async () => {
    await createTestItem(w.alice.actor, w.project.id, {
      labels: ["hidden-codename"],
      restriction: { userIds: [w.alice.user.id], groupIds: [] },
    });
    await createTestItem(w.alice.actor, w.project.id, { labels: ["hiking"] });
    expect(
      await suggestLabels(db(), w.bob.actor, { projectId: w.project.id, prefix: "hi" }),
    ).toEqual(["hiking"]);
    expect(
      await suggestLabels(db(), w.alice.actor, { projectId: w.project.id, prefix: "hi" }),
    ).toEqual(["hidden-codename", "hiking"]);
  });
});

describe("access requests (12.7, C6, D25)", () => {
  it("answers the same whatever exists, and stores a request only for a hidden item", async () => {
    const hidden = await createTestItem(w.alice.actor, w.project.id, {
      restriction: { userIds: [w.alice.user.id], groupIds: [] },
    });
    const visible = await createTestItem(w.alice.actor, w.project.id);
    const before = await db().select({ id: itemAccessRequests.id }).from(itemAccessRequests);
    for (const key of [visible.key, `${w.project.key}-999999`, "NOPE-1", "not a key"]) {
      await requestItemAccess(db(), w.bob.actor, { key, note: "", emailEnabled: false });
    }
    expect((await db().select({ id: itemAccessRequests.id }).from(itemAccessRequests)).length).toBe(
      before.length,
    );
    await requestItemAccess(db(), w.bob.actor, { key: hidden.key.toLowerCase(), note: "Please", emailEnabled: true });
    await requestItemAccess(db(), w.bob.actor, { key: hidden.key, note: "Again", emailEnabled: false });
    const requests = await listProjectAccessRequests(db(), w.admin.actor, w.project.id);
    const mine = requests.filter((r) => r.itemId === hidden.itemId);
    expect(mine).toHaveLength(1);
    // The admin can't view it, so no summary (D25).
    expect(mine[0]).toMatchObject({ key: hidden.key, note: "Please", summary: null, restricted: true });
    // Admins and the person who set the restriction are told (C6).
    for (const answerer of [w.admin, w.alice]) {
      const kinds = await db()
        .select({ kind: accountNotices.kind })
        .from(accountNotices)
        .where(eq(accountNotices.userId, answerer.user.id));
      expect(kinds.map((k) => k.kind)).toContain("item_access_requested");
    }
    // The setter sees it on the item, adds the requester, and it closes.
    const item = await getItem(db(), w.alice.actor, { id: hidden.itemId });
    expect(item.accessRequests.map((r) => r.note)).toEqual(["Please"]);
    expect(await code(() => grantAccessRequest(db(), w.admin.actor, mine[0].id))).toBe("forbidden");
    await grantAccessRequest(db(), w.alice.actor, mine[0].id);
    expect((await getItem(db(), w.bob.actor, { id: hidden.itemId })).id).toBe(hidden.itemId);
    expect(
      (await listProjectAccessRequests(db(), w.admin.actor, w.project.id)).filter(
        (r) => r.itemId === hidden.itemId,
      ),
    ).toEqual([]);
  });

  it("reaches admins for someone outside the project, who can dismiss it", async () => {
    const { key, itemId } = await createTestItem(w.alice.actor, w.project.id);
    await requestItemAccess(db(), w.outsider.actor, { key, note: "", emailEnabled: false });
    const [request] = (await listProjectAccessRequests(db(), w.admin.actor, w.project.id)).filter(
      (r) => r.itemId === itemId,
    );
    expect(request).toMatchObject({ requesterHasProject: false, restricted: false, summary: expect.any(String) });
    expect(await code(() => dismissAccessRequest(db(), w.bob.actor, request.id))).toBe("not_found");
    await dismissAccessRequest(db(), w.admin.actor, request.id);
    expect(await code(() => dismissAccessRequest(db(), w.admin.actor, request.id))).toBe("not_found");
  });

  it("limits a person to 20 open requests and refuses long notes", async () => {
    const asker = await person();
    for (let index = 0; index < 22; index += 1) {
      const { key } = await createTestItem(w.alice.actor, w.project.id);
      await requestItemAccess(db(), asker.actor, { key, note: "", emailEnabled: false });
    }
    const open = await db()
      .select({ id: itemAccessRequests.id })
      .from(itemAccessRequests)
      .where(eq(itemAccessRequests.requesterUserId, asker.user.id));
    expect(open).toHaveLength(20);
    expect(
      await code(() =>
        requestItemAccess(db(), asker.actor, { key: "X-1", note: "x".repeat(501), emailEnabled: false }),
      ),
    ).toBe("validation_failed");
  });
});

describe("item types (2.1, D1, D2)", () => {
  it("organization admins add and rename types; others can't", async () => {
    const orgAdmin = await person({ admin: true });
    const name = `Spike ${randomUUID().slice(0, 6)}`;
    const { itemTypeId } = await createItemType(db(), orgAdmin.actor, {
      name,
      icon: "idea",
      level: "standard",
    });
    expect(
      await code(() => createItemType(db(), orgAdmin.actor, { name: name.toUpperCase(), icon: "idea", level: "standard" })),
    ).toBe("conflict");
    await changeItemType(db(), orgAdmin.actor, {
      itemTypeId,
      name: `${name}!`,
      icon: "risk",
      expectedVersion: 1,
    });
    expect((await listItemTypes(db(), orgAdmin.actor)).find((t) => t.id === itemTypeId)).toMatchObject({
      name: `${name}!`,
      icon: "risk",
      version: 2,
    });
    expect(await code(() => listItemTypes(db(), w.admin.actor))).toBe("forbidden");
  });

  it("project admins choose types, keeping at least one standard type, and old items keep theirs", async () => {
    const project = await createProjectRow(w.sbu.id, w.admin.user);
    await grantRole(project.id, { type: "sbu", id: w.sbu.id }, "member");
    const bug = await builtInTypeId("bug");
    const { itemId } = await createTestItem(w.alice.actor, project.id, { itemTypeId: bug });
    const { types, version } = await getProjectItemTypes(db(), w.admin.actor, project.id);
    expect(types.find((t) => t.id === bug)).toMatchObject({ enabled: true, items: 1 });
    const subtask = await builtInTypeId("subtask");
    expect(
      await code(() =>
        setProjectItemTypes(db(), w.admin.actor, {
          projectId: project.id,
          itemTypeIds: [subtask],
          expectedVersion: version,
        }),
      ),
    ).toBe("validation_failed");
    await setProjectItemTypes(db(), w.admin.actor, {
      projectId: project.id,
      itemTypeIds: [await builtInTypeId("task")],
      expectedVersion: version,
    });
    expect((await getItem(db(), w.alice.actor, { id: itemId })).type.name).toBe("Bug");
    expect(await code(() => createTestItem(w.alice.actor, project.id, { itemTypeId: bug }))).toBe(
      "validation_failed",
    );
    expect(await code(() => getProjectItemTypes(db(), w.alice.actor, project.id))).toBe("forbidden");
  });

  it("a project created by the command gets its template's types", async () => {
    const result = await createProject(db(), w.admin.actor, {
      sbuId: w.sbu.id,
      key: `B${randomUUID().replace(/[^a-z]/g, "").slice(0, 8).toUpperCase().padEnd(8, "Q")}`,
      name: `Basic ${randomUUID()}`,
      description: "",
      leadUserId: w.admin.user.id,
      color: "teal",
      template: "basic",
    });
    if (result.outcome !== "created") throw new Error("not created");
    const [project] = await db().select().from(projects).where(eq(projects.key, result.key));
    const names = await db()
      .select({ builtIn: itemTypes.builtIn })
      .from(projectItemTypes)
      .innerJoin(itemTypes, eq(itemTypes.id, projectItemTypes.itemTypeId))
      .where(eq(projectItemTypes.projectId, project.id));
    expect(names.map((n) => n.builtIn).sort()).toEqual(["bug", "subtask", "task"]);
  });
});

describe("what audit and outbox hold (D27)", () => {
  it("never a summary, description, label or name", async () => {
    const rows = await db().select({ details: auditEvents.details }).from(auditEvents);
    const outbox = await db().select({ payload: outboxEvents.payload }).from(outboxEvents);
    const text = JSON.stringify([rows, outbox]);
    for (const secret of ["Secret", "Check the tide gauge", "hidden-codename", "Alice Aster", "Please"]) {
      expect(text).not.toContain(secret);
    }
  });
});
