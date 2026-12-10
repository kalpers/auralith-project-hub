import { randomUUID } from "node:crypto";

import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { getDatabase } from "@/db";
import { auditEvents, linkTypes, priorities, resolutions, workItems } from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import type { Actor } from "@/modules/permissions/authorize";
import {
  archiveLinkType,
  archiveRankedEntry,
  changeLinkType,
  createLinkType,
  createRankedEntry,
  listLinkTypesForAdmin,
  listPriorities,
  listResolutionsForAdmin,
  moveRankedEntry,
  renameRankedEntry,
  setDefaultRankedEntry,
} from "@/modules/work-items/global-lists";
import { addItemLink, listItemLinks } from "@/modules/work-items/links";
import { createItem } from "@/modules/work-items/work-items";
import { transitionItem } from "@/workflows/transition-item";
import { getWorkflow } from "@/modules/workflows/workflows";

import { actorFor, createUser } from "../../helpers/accounts";
import { createTestItem } from "../../helpers/items";
import { ownerDb } from "../../helpers/owner-database";
import { createProjectRow, createSbuRow, grantRole, builtInTypeId } from "../../helpers/projects";

// 16.2, Phase 20 D1 to D7. The test database is shared, so every entry made here is new and the
// defaults the other tests rely on are put back at the end.

const db = () => getDatabase();
let admin: Actor;
let member: Actor;
let projectId: string;
let projectKey: string;
let originalPriorityDefault: string;
let originalResolutionDefault: string;

async function refusal(work: Promise<unknown>): Promise<string> {
  try {
    await work;
  } catch (error) {
    if (error instanceof AppError) return error.code;
    throw error;
  }
  return "allowed";
}

const name = (prefix: string) => `${prefix} ${randomUUID().slice(0, 8)}`;
const priorityRows = async () => listPriorities(db(), admin);
const resolutionRows = async () => listResolutionsForAdmin(db(), admin);

beforeAll(async () => {
  const adminUser = await createUser({ admin: true, name: "Lia Lists" });
  const memberUser = await createUser({ name: "Milo Member" });
  admin = await actorFor(adminUser);
  member = await actorFor(memberUser);
  const sbu = await createSbuRow([memberUser], [adminUser]);
  const project = await createProjectRow(sbu.id, adminUser, "basic");
  await grantRole(project.id, { type: "sbu", id: sbu.id }, "member");
  projectId = project.id;
  projectKey = project.key;
  originalPriorityDefault = (await priorityRows()).find((row) => row.isDefault)!.id;
  originalResolutionDefault = (await resolutionRows()).find((row) => row.isDefault)!.id;
});

afterAll(async () => {
  const priority = (await priorityRows()).find((row) => row.id === originalPriorityDefault)!;
  await setDefaultRankedEntry(db(), admin, { list: "priority", id: priority.id, expectedVersion: priority.version });
  const resolution = (await resolutionRows()).find((row) => row.id === originalResolutionDefault)!;
  await setDefaultRankedEntry(db(), admin, { list: "resolution", id: resolution.id, expectedVersion: resolution.version });
});

describe("who may edit the lists", () => {
  it("only holders of lists.manage, whatever the operation", async () => {
    const [priority] = await priorityRows();
    const [type] = await listLinkTypesForAdmin(db(), admin);
    const calls = {
      listPriorities: (actor: Actor | null) => listPriorities(db(), actor),
      listResolutions: (actor: Actor | null) => listResolutionsForAdmin(db(), actor),
      listLinkTypes: (actor: Actor | null) => listLinkTypesForAdmin(db(), actor),
      createPriority: (actor: Actor | null) => createRankedEntry(db(), actor, { list: "priority", name: name("No") }),
      renamePriority: (actor: Actor | null) =>
        renameRankedEntry(db(), actor, { list: "priority", id: priority.id, name: priority.name, expectedVersion: priority.version }),
      movePriority: (actor: Actor | null) =>
        moveRankedEntry(db(), actor, { list: "priority", id: priority.id, direction: "up", expectedVersion: priority.version }),
      defaultPriority: (actor: Actor | null) =>
        setDefaultRankedEntry(db(), actor, { list: "priority", id: priority.id, expectedVersion: priority.version }),
      archivePriority: (actor: Actor | null) =>
        archiveRankedEntry(db(), actor, { list: "priority", id: priority.id, archived: false, expectedVersion: priority.version }),
      createLinkType: (actor: Actor | null) =>
        createLinkType(db(), actor, { name: name("No"), outward: "a", inward: "b", symmetric: false }),
      changeLinkType: (actor: Actor | null) =>
        changeLinkType(db(), actor, { id: type.id, name: type.name, outward: type.outward, inward: type.inward, expectedVersion: type.version }),
      archiveLinkType: (actor: Actor | null) =>
        archiveLinkType(db(), actor, { id: type.id, archived: false, expectedVersion: type.version }),
    };
    for (const [operation, run] of Object.entries(calls)) {
      expect(await refusal(run(null)), `${operation} signed out`).toBe("unauthenticated");
      expect(await refusal(run(member)), `${operation} as a member`).toBe("forbidden");
    }
    // The admin passes authorization on all of them (some then end in a conflict, which is fine).
    expect(await refusal(calls.listPriorities(admin))).toBe("allowed");
  });
});

describe("priorities and resolutions", () => {
  it("adds, renames and orders, with names unique without regard to case", async () => {
    const first = name("Urgent");
    const { id } = await createRankedEntry(db(), admin, { list: "priority", name: first });
    expect(await refusal(createRankedEntry(db(), admin, { list: "priority", name: first.toUpperCase() }))).toBe("conflict");
    const added = (await priorityRows()).find((row) => row.id === id)!;
    expect(added.isDefault).toBe(false);
    expect(added.rank).toBe(Math.max(...(await priorityRows()).map((row) => row.rank)));

    const renamed = name("Critical");
    await renameRankedEntry(db(), admin, { list: "priority", id, name: renamed, expectedVersion: added.version });
    expect((await priorityRows()).find((row) => row.id === id)!.name).toBe(renamed);
    // A stale version is a conflict.
    expect(await refusal(renameRankedEntry(db(), admin, { list: "priority", id, name: name("Late"), expectedVersion: added.version }))).toBe("conflict");

    const before = (await priorityRows()).map((row) => row.id);
    const current = (await priorityRows()).find((row) => row.id === id)!;
    await moveRankedEntry(db(), admin, { list: "priority", id, direction: "up", expectedVersion: current.version });
    const after = (await priorityRows()).map((row) => row.id);
    expect(after.indexOf(id)).toBe(before.indexOf(id) - 1);
    // Ranks stay distinct and in order.
    const ranks = (await priorityRows()).map((row) => row.rank);
    expect(new Set(ranks).size).toBe(ranks.length);
    expect([...ranks].sort((a, b) => a - b)).toEqual(ranks);
  });

  it("changes the default, refuses to archive it, and archives the rest", async () => {
    const { id } = await createRankedEntry(db(), admin, { list: "priority", name: name("Default") });
    const rows = await priorityRows();
    const entry = rows.find((row) => row.id === id)!;
    await setDefaultRankedEntry(db(), admin, { list: "priority", id, expectedVersion: entry.version });
    const after = await priorityRows();
    expect(after.filter((row) => row.isDefault).map((row) => row.id)).toEqual([id]);
    const now = after.find((row) => row.id === id)!;
    expect(await refusal(archiveRankedEntry(db(), admin, { list: "priority", id, archived: true, expectedVersion: now.version }))).toBe("validation_failed");
    // Put the old default back, then archive this one.
    const old = after.find((row) => row.id === originalPriorityDefault)!;
    await setDefaultRankedEntry(db(), admin, { list: "priority", id: old.id, expectedVersion: old.version });
    const fresh = (await priorityRows()).find((row) => row.id === id)!;
    await archiveRankedEntry(db(), admin, { list: "priority", id, archived: true, expectedVersion: fresh.version });
    expect((await priorityRows()).find((row) => row.id === id)!.archived).toBe(true);
    // An archived priority can't become the default.
    const archived = (await priorityRows()).find((row) => row.id === id)!;
    expect(await refusal(setDefaultRankedEntry(db(), admin, { list: "priority", id, expectedVersion: archived.version }))).toBe("validation_failed");
  });

  it("keeps an archived priority on its items but doesn't offer or accept it for new ones", async () => {
    const { id } = await createRankedEntry(db(), admin, { list: "priority", name: name("Retired") });
    const item = await createTestItem(member, projectId, { priorityId: id });
    const entry = (await priorityRows()).find((row) => row.id === id)!;
    await archiveRankedEntry(db(), admin, { list: "priority", id, archived: true, expectedVersion: entry.version });
    const [row] = await db().select({ priorityId: workItems.priorityId }).from(workItems).where(eq(workItems.id, item.itemId));
    expect(row.priorityId).toBe(id);
    expect(
      await refusal(
        createItem(db(), member, {
          projectId,
          itemTypeId: await builtInTypeId("task"),
          summary: "Uses a retired priority",
          description: null,
          priorityId: id,
          assigneeUserId: null,
          labels: [],
          dueDate: null,
          parentId: null,
          restriction: null,
          requestKey: randomUUID(),
        }),
      ),
    ).toBe("validation_failed");
    // Restoring brings it back.
    const archived = (await priorityRows()).find((row) => row.id === id)!;
    await archiveRankedEntry(db(), admin, { list: "priority", id, archived: false, expectedVersion: archived.version });
    expect((await priorityRows()).find((row) => row.id === id)!.archived).toBe(false);
  });

  it("moves an item to done with the organization's default resolution, and the new one after it changes", async () => {
    const { id } = await createRankedEntry(db(), admin, { list: "resolution", name: name("Shipped") });
    const entry = (await resolutionRows()).find((row) => row.id === id)!;
    await setDefaultRankedEntry(db(), admin, { list: "resolution", id, expectedVersion: entry.version });

    const workflow = await getWorkflow(db(), admin, { projectKey });
    const done = workflow.published.statuses.find((status) => status.category === "done")!;
    const made = await createTestItem(member, projectId);
    const [current] = await db().select({ statusId: workItems.statusId }).from(workItems).where(eq(workItems.id, made.itemId));
    await transitionItem(db(), member, {
      itemId: made.itemId,
      shownStatusId: current.statusId,
      toStatusId: done.id,
      resolutionId: null,
      requestKey: randomUUID(),
    });
    const [after] = await db().select({ resolutionId: workItems.resolutionId }).from(workItems).where(eq(workItems.id, made.itemId));
    expect(after.resolutionId).toBe(id);
    // An archived resolution can't be chosen for a move.
    const spare = await createRankedEntry(db(), admin, { list: "resolution", name: name("Spare") });
    const spareRow = (await resolutionRows()).find((row) => row.id === spare.id)!;
    await archiveRankedEntry(db(), admin, { list: "resolution", id: spare.id, archived: true, expectedVersion: spareRow.version });
    const second = await createTestItem(member, projectId);
    const [secondStatus] = await db().select({ statusId: workItems.statusId }).from(workItems).where(eq(workItems.id, second.itemId));
    await expect(
      transitionItem(db(), member, {
        itemId: second.itemId,
        shownStatusId: secondStatus.statusId,
        toStatusId: done.id,
        resolutionId: spare.id,
        requestKey: randomUUID(),
      }),
    ).rejects.toBeInstanceOf(AppError);
  });

  it("refuses a name that is empty, long or has a line break, and holds a list to 50 entries", async () => {
    for (const bad of ["   ", "x".repeat(61), "two\nlines"]) {
      expect(await refusal(createRankedEntry(db(), admin, { list: "priority", name: bad })), JSON.stringify(bad)).toBe("validation_failed");
    }
    const present = (await priorityRows()).length;
    const organizationId = (await db().select({ id: priorities.organizationId }).from(priorities).limit(1))[0].id;
    // Filler rows made as the owner, and removed again, so the shared test database is left as found.
    const filler = Array.from({ length: 50 - present }, (_, index) => ({
      organizationId,
      name: `Filler ${index} ${randomUUID().slice(0, 6)}`,
      rank: 10_000 + index,
    }));
    try {
      await ownerDb().insert(priorities).values(filler);
      expect(await refusal(createRankedEntry(db(), admin, { list: "priority", name: name("One too many") }))).toBe("validation_failed");
    } finally {
      await ownerDb().delete(priorities).where(inArray(priorities.name, filler.map((row) => row.name)));
    }
  });
});

describe("link types", () => {
  it("adds a type, renames its phrases, and keeps an archived one on its links without offering it", async () => {
    const created = await createLinkType(db(), admin, { name: name("Supports"), outward: "supports", inward: "is supported by", symmetric: false });
    const types = await listLinkTypesForAdmin(db(), admin);
    const type = types.find((row) => row.id === created.id)!;
    expect(type.builtIn).toBeNull();

    const first = await createTestItem(member, projectId);
    const second = await createTestItem(member, projectId);
    await addItemLink(db(), member, { itemId: first.itemId, linkTypeId: type.id, otherItemId: second.itemId, outward: true });

    await changeLinkType(db(), admin, { id: type.id, name: type.name, outward: "backs", inward: "is backed by", expectedVersion: type.version });
    const renamed = (await listLinkTypesForAdmin(db(), admin)).find((row) => row.id === type.id)!;
    expect(renamed.outward).toBe("backs");

    await archiveLinkType(db(), admin, { id: type.id, archived: true, expectedVersion: renamed.version });
    // The link already made still reads, by its new phrase.
    const shown = await listItemLinks(db(), member, first.itemId);
    expect(JSON.stringify(shown)).toContain("backs");
    // But no new link, and it isn't offered.
    const third = await createTestItem(member, projectId);
    expect(
      await refusal(addItemLink(db(), member, { itemId: first.itemId, linkTypeId: type.id, otherItemId: third.itemId, outward: true })),
    ).toBe("validation_failed");
    expect(JSON.stringify(shown)).not.toContain('"types":[{"id":"' + type.id);
  });

  it("never archives a built-in type, and a symmetric type keeps one phrase", async () => {
    const built = (await listLinkTypesForAdmin(db(), admin)).find((row) => row.builtIn === "clones")!;
    expect(await refusal(archiveLinkType(db(), admin, { id: built.id, archived: true, expectedVersion: built.version }))).toBe("validation_failed");
    const symmetric = await createLinkType(db(), admin, { name: name("Pairs"), outward: "pairs with", inward: "ignored", symmetric: true });
    const row = (await listLinkTypesForAdmin(db(), admin)).find((entry) => entry.id === symmetric.id)!;
    expect(row.inward).toBe("pairs with");
    expect(row.symmetric).toBe(true);
    // Names are unique without regard to case.
    expect(await refusal(createLinkType(db(), admin, { name: row.name.toUpperCase(), outward: "a", inward: "b", symmetric: false }))).toBe("conflict");
  });
});

describe("the audit trail of list edits", () => {
  it("records IDs and the list only, never a name", async () => {
    const secret = name("Never in audit");
    const { id } = await createRankedEntry(db(), admin, { list: "resolution", name: secret });
    const rows = await db()
      .select({ event: auditEvents.event, details: auditEvents.details })
      .from(auditEvents)
      .where(and(eq(auditEvents.targetId, id)));
    expect(rows.map((row) => row.event)).toEqual(["lists.created"]);
    expect(rows[0].details).toEqual({ list: "resolution" });
    expect(JSON.stringify(rows)).not.toContain(secret);
    // Keep the shared lists tidy for the other tests.
    const entry = (await resolutionRows()).find((row) => row.id === id)!;
    await archiveRankedEntry(db(), admin, { list: "resolution", id, archived: true, expectedVersion: entry.version });
    expect(await db().select().from(priorities).limit(1)).toHaveLength(1);
    expect(await db().select().from(resolutions).limit(1)).toHaveLength(1);
    expect(await db().select().from(linkTypes).limit(1)).toHaveLength(1);
  });
});
