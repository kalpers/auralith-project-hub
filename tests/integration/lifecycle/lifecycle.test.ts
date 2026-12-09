import { randomUUID } from "node:crypto";

import { and, eq, inArray, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { getDatabase } from "@/db";
import {
  auditEvents,
  itemKeyHistory,
  projectKeyHistory,
  projects,
  workItemHistory,
  workItems,
} from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import { jobKinds } from "@/infrastructure/jobs/job-kinds";
import { runJobs } from "@/infrastructure/jobs/run-jobs";
import { addComment } from "@/modules/comments/comments";
import { createComponent } from "@/modules/releases/releases";
import { archiveProject, changeProjectKey, currentKeyForOldKey, restoreProject } from "@/modules/projects/project-lifecycle";
import { createProject } from "@/modules/projects/projects";
import { TRASH_DAYS } from "@/modules/projects/lifecycle-rules";
import { logWork } from "@/modules/time-tracking/work-logs";
import { addItemLink } from "@/modules/work-items/links";
import { deleteItem, listTrash, purgeExpiredTrash, restoreItem } from "@/modules/work-items/trash";
import { getItem, listProjectItems, updateItemField } from "@/modules/work-items/work-items";
import { cloneItem } from "@/workflows/clone-item";
import { deleteProject, listArchivedProjects } from "@/workflows/delete-project";
import { moveItem, previewMove } from "@/workflows/move-item";

import { actorFor, createUser } from "../../helpers/accounts";
import { createTestItem, paragraphDoc } from "../../helpers/items";
import { createProjectRow, createSbuRow, grantRole, uniqueKey } from "../../helpers/projects";
import { ownerDb } from "../../helpers/owner-database";
import { runningSprint } from "../../helpers/sprints";

/**
 * Phase 18: archiving, key changes, cloning, moving, the trash and deleting a project. Each test
 * makes its own project, so they never share a key.
 */
const db = () => getDatabase();

type World = Awaited<ReturnType<typeof world>>;

/** An SBU with an admin and a member, a Scrum project, and an outsider who can't browse it. */
async function world() {
  const admin = await createUser({ name: "Alma Admin" });
  const member = await createUser({ name: "Milo Member" });
  const outsider = await createUser({ name: "Olga Outsider" });
  const orgAdmin = await createUser({ admin: true, name: "Orla Org" });
  const sbu = await createSbuRow([member], [admin]);
  const project = await createProjectRow(sbu.id, admin, "scrum");
  await grantRole(project.id, { type: "sbu", id: sbu.id }, "member");
  return {
    admin,
    member,
    outsider,
    orgAdmin,
    sbu,
    project,
    adminActor: await actorFor(admin),
    memberActor: await actorFor(member),
    outsiderActor: await actorFor(outsider),
    orgAdminActor: await actorFor(orgAdmin),
  };
}

async function refusal(work: Promise<unknown>): Promise<string> {
  try {
    await work;
  } catch (error) {
    if (error instanceof AppError) return error.code;
    throw error;
  }
  return "allowed";
}

const history = async (itemId: string) =>
  (await db().select({ field: workItemHistory.field }).from(workItemHistory).where(eq(workItemHistory.itemId, itemId))).map(
    (row) => row.field,
  );

describe("the trash", () => {
  let w: World;
  beforeAll(async () => {
    w = await world();
  });

  it("hides a deleted item like a missing one, keeps it 30 days, and restores it with its subtasks", async () => {
    const parent = await createTestItem(w.adminActor, w.project.id);
    const subtask = await createTestItem(w.adminActor, w.project.id, { parentId: parent.itemId });
    const other = await createTestItem(w.adminActor, w.project.id);

    // Confirmation names the key; the wrong one changes nothing.
    expect(await refusal(deleteItem(db(), w.adminActor, { itemId: parent.itemId, confirmKey: "nope" }))).toBe("validation_failed");
    // Members don't hold "delete items".
    expect(await refusal(deleteItem(db(), w.memberActor, { itemId: parent.itemId, confirmKey: parent.key }))).toBe("forbidden");
    await deleteItem(db(), w.adminActor, { itemId: parent.itemId, confirmKey: parent.key.toLowerCase() });

    // Hidden and missing answer the same for everyone, the person who deleted it included.
    const missing = await refusal(getItem(db(), w.adminActor, { id: randomUUID() }));
    for (const actor of [w.adminActor, w.memberActor]) {
      for (const id of [parent.itemId, subtask.itemId]) expect(await refusal(getItem(db(), actor, { id }))).toBe(missing);
    }
    expect(missing).toBe("not_found");
    const listed = await listProjectItems(db(), w.memberActor, { projectKey: w.project.key, sort: "key", descending: false, page: 1 });
    expect(listed.items.map((item) => item.id)).toEqual([other.itemId]);

    // The trash shows it, once, to people who may delete; subtasks come back with their parent.
    const trash = await listTrash(db(), w.adminActor, { projectKey: w.project.key });
    expect(trash.rows.map((row) => row.key)).toEqual([parent.key]);
    expect(trash.rows[0].daysLeft).toBe(TRASH_DAYS);
    expect(await refusal(listTrash(db(), w.memberActor, { projectKey: w.project.key }))).toBe("not_found");
    expect(await refusal(listTrash(db(), w.outsiderActor, { projectKey: w.project.key }))).toBe("not_found");
    expect(await refusal(restoreItem(db(), w.memberActor, { itemId: parent.itemId }))).toBe("forbidden");
    expect(await refusal(restoreItem(db(), w.outsiderActor, { itemId: parent.itemId }))).toBe("not_found");
    expect(await refusal(restoreItem(db(), w.adminActor, { itemId: subtask.itemId }))).toBe("not_possible");
    // A live item is not in the trash.
    expect(await refusal(restoreItem(db(), w.adminActor, { itemId: other.itemId }))).toBe("not_found");

    await restoreItem(db(), w.adminActor, { itemId: parent.itemId });
    for (const id of [parent.itemId, subtask.itemId]) expect(await refusal(getItem(db(), w.memberActor, { id }))).toBe("allowed");
    expect(await history(parent.itemId)).toEqual(expect.arrayContaining(["created", "trashed"]));
    const events = await db().select({ event: auditEvents.event }).from(auditEvents).where(eq(auditEvents.targetId, parent.itemId));
    expect(events.map((row) => row.event)).toEqual(expect.arrayContaining(["items.deleted", "items.restored"]));
  });

  it("purges items after 30 days with everything about them, and never an audit row", async () => {
    const item = await createTestItem(w.adminActor, w.project.id);
    const fresh = await createTestItem(w.adminActor, w.project.id);
    await addComment(db(), w.adminActor, { itemId: item.itemId, replyToId: null, body: paragraphDoc("hello"), requestKey: randomUUID() });
    await logWork(db(), w.adminActor, { itemId: item.itemId, workDate: new Date().toISOString().slice(0, 10), minutes: 30, note: "", remaining: { kind: "leave" }, requestKey: randomUUID() });
    await deleteItem(db(), w.adminActor, { itemId: item.itemId, confirmKey: item.key });
    await deleteItem(db(), w.adminActor, { itemId: fresh.itemId, confirmKey: fresh.key });
    // Before 30 days, nothing goes.
    await ownerDb()
      .update(workItems)
      .set({ deletedAt: sql`now() - interval '29 days'` })
      .where(eq(workItems.id, item.itemId));
    expect(await purgeExpiredTrash(db())).toBe(0);
    await ownerDb()
      .update(workItems)
      .set({ deletedAt: sql`now() - interval '31 days'` })
      .where(eq(workItems.id, item.itemId));
    expect(await purgeExpiredTrash(db())).toBe(1);

    expect(await db().select({ id: workItems.id }).from(workItems).where(eq(workItems.id, item.itemId))).toEqual([]);
    expect(await db().select({ id: workItemHistory.id }).from(workItemHistory).where(eq(workItemHistory.itemId, item.itemId))).toEqual([]);
    // The one in the trash for a day stays.
    expect(await db().select({ id: workItems.id }).from(workItems).where(eq(workItems.id, fresh.itemId))).toHaveLength(1);
    // Audit keeps its rows, with IDs and counts only.
    const purged = await db().select().from(auditEvents).where(and(eq(auditEvents.event, "items.purged"), eq(auditEvents.targetId, w.project.id)));
    expect(purged).toHaveLength(1);
    expect(purged[0].details).toEqual({ projectId: w.project.id, items: 1 });
    const deleted = await db().select({ id: auditEvents.id }).from(auditEvents).where(and(eq(auditEvents.event, "items.deleted"), eq(auditEvents.targetId, item.itemId)));
    expect(deleted).toHaveLength(1);
  });

  it("lets the runtime role delete history only through the purge functions", async () => {
    const item = await createTestItem(w.adminActor, w.project.id);
    // Not directly.
    await expect(db().execute(sql`delete from work_item_history where item_id = ${item.itemId}`)).rejects.toThrow();
    await expect(db().execute(sql`update work_item_history set field = 'summary' where item_id = ${item.itemId}`)).rejects.toThrow();
    await expect(db().execute(sql`delete from audit_events where target_id = ${item.itemId}`)).rejects.toThrow();
    // Not through a function on a live item, and not the helpers that aren't granted.
    await db().execute(sql`select purge_trashed_items(array[${item.itemId}::uuid])`);
    expect(await db().select({ id: workItems.id }).from(workItems).where(eq(workItems.id, item.itemId))).toHaveLength(1);
    await expect(db().execute(sql`select purge_item_batch(array[${item.itemId}::uuid])`)).rejects.toThrow();
    await expect(db().execute(sql`select purge_project(${w.project.id}::uuid)`)).rejects.toThrow();
  });
});

describe("archiving a project", () => {
  it("refuses every change, keeps reads, hides it from pickers and restores", async () => {
    const w = await world();
    const item = await createTestItem(w.adminActor, w.project.id);
    expect(await refusal(archiveProject(db(), w.memberActor, { projectId: w.project.id }))).toBe("forbidden");
    expect(await refusal(archiveProject(db(), w.outsiderActor, { projectId: w.project.id }))).toBe("not_found");
    await archiveProject(db(), w.adminActor, { projectId: w.project.id });

    // Changes are refused with one message; reading goes on.
    expect(await refusal(createTestItem(w.adminActor, w.project.id))).toBe("archived");
    expect(
      await refusal(updateItemField(db(), w.adminActor, { itemId: item.itemId, field: "summary", shown: "x", value: "y" })),
    ).toBe("archived");
    expect(await refusal(deleteItem(db(), w.adminActor, { itemId: item.itemId, confirmKey: item.key }))).toBe("archived");
    expect(await refusal(addComment(db(), w.memberActor, { itemId: item.itemId, replyToId: null, body: paragraphDoc("x"), requestKey: randomUUID() }))).toBe("archived");
    expect(await refusal(getItem(db(), w.memberActor, { id: item.itemId }))).toBe("allowed");
    expect(await refusal(archiveProject(db(), w.adminActor, { projectId: w.project.id }))).toBe("archived");

    const { listProjects } = await import("@/modules/projects/projects");
    expect((await listProjects(db(), w.memberActor)).map((p) => p.id)).not.toContain(w.project.id);
    expect((await listProjects(db(), w.memberActor, { includeArchived: true })).map((p) => p.id)).toContain(w.project.id);

    // Only an administrator restores it, and then everything works again.
    expect(await refusal(restoreProject(db(), w.memberActor, { projectId: w.project.id }))).toBe("forbidden");
    await restoreProject(db(), w.adminActor, { projectId: w.project.id });
    expect(await refusal(createTestItem(w.adminActor, w.project.id))).toBe("allowed");
    expect(await refusal(restoreProject(db(), w.adminActor, { projectId: w.project.id }))).toBe("conflict");
  });

  it("is refused while a sprint is active", async () => {
    const w = await world();
    const item = await createTestItem(w.adminActor, w.project.id);
    await runningSprint(w.adminActor, w.project.id, [item.itemId]);
    expect(await refusal(archiveProject(db(), w.adminActor, { projectId: w.project.id }))).toBe("not_possible");
  });
});

describe("changing a project's key", () => {
  it("keeps old keys leading to the project, only for people who can browse it, and never reuses them", async () => {
    const w = await world();
    const item = await createTestItem(w.adminActor, w.project.id);
    const [{ version }] = await db().select({ version: projects.version }).from(projects).where(eq(projects.id, w.project.id));
    const newKey = uniqueKey();
    expect(await refusal(changeProjectKey(db(), w.memberActor, { projectId: w.project.id, newKey, expectedVersion: version }))).toBe("forbidden");
    expect(await refusal(changeProjectKey(db(), w.adminActor, { projectId: w.project.id, newKey: "a1", expectedVersion: version }))).toBe("validation_failed");
    expect(await changeProjectKey(db(), w.adminActor, { projectId: w.project.id, newKey: newKey.toLowerCase(), expectedVersion: version })).toEqual({ outcome: "changed", key: newKey });

    // The old address finds the item for a reader, who is shown its current key.
    const found = await getItem(db(), w.memberActor, { projectKey: w.project.key, number: item.key.split("-")[1] as never });
    expect(found.key).toBe(`${newKey}-${found.key.split("-")[1]}`);
    expect(await currentKeyForOldKey(db(), w.memberActor, w.project.key)).toBe(newKey);
    // A stranger gets what a key that never existed gets.
    const never = await refusal(getItem(db(), w.outsiderActor, { projectKey: uniqueKey(), number: 1 }));
    expect(await refusal(getItem(db(), w.outsiderActor, { projectKey: w.project.key, number: Number(found.key.split("-")[1]) }))).toBe(never);
    expect(await currentKeyForOldKey(db(), w.outsiderActor, w.project.key)).toBeNull();
    expect(await currentKeyForOldKey(db(), w.outsiderActor, uniqueKey())).toBeNull();

    // The old key can't be taken by another project, and the audit holds keys only.
    const created = await createProject(db(), w.adminActor, {
      sbuId: w.sbu.id,
      key: w.project.key,
      name: `Again ${randomUUID().slice(0, 6)}`,
      description: "",
      leadUserId: w.admin.id,
      color: "teal",
      template: "basic",
    });
    expect(created).toEqual({ outcome: "key-taken" });
    const events = await db().select().from(auditEvents).where(and(eq(auditEvents.event, "projects.key-changed"), eq(auditEvents.targetId, w.project.id)));
    expect(events[0].details).toEqual({ from: w.project.key, to: newKey });

    // Going back to a key it had is allowed.
    const [{ version: next }] = await db().select({ version: projects.version }).from(projects).where(eq(projects.id, w.project.id));
    expect(await changeProjectKey(db(), w.adminActor, { projectId: w.project.id, newKey: w.project.key, expectedVersion: next })).toEqual({ outcome: "changed", key: w.project.key });
    expect(await db().select().from(projectKeyHistory).where(eq(projectKeyHistory.projectId, w.project.id))).toHaveLength(1);
  });
});

describe("cloning", () => {
  it("copies fields, subtasks and links, never comments, history or work logs", async () => {
    const w = await world();
    const original = await createTestItem(w.adminActor, w.project.id, {
      summary: "Original",
      description: paragraphDoc("details") as never,
      labels: ["red"],
      assigneeUserId: w.member.id,
    });
    const subtask = await createTestItem(w.adminActor, w.project.id, { parentId: original.itemId, summary: "Sub" });
    const linked = await createTestItem(w.adminActor, w.project.id);
    await addComment(db(), w.adminActor, { itemId: original.itemId, replyToId: null, body: paragraphDoc("secret"), requestKey: randomUUID() });
    const [relates] = await db().execute<{ id: string }>(sql`select id from link_types where built_in = 'relates' limit 1`);
    await addItemLink(db(), w.adminActor, { itemId: original.itemId, linkTypeId: relates.id, otherItemId: linked.itemId, outward: true });

    const copy = await cloneItem(db(), w.memberActor, {
      itemId: original.itemId,
      summary: "Copy of it",
      includeSubtasks: true,
      includeLinks: true,
      requestKey: randomUUID(),
    });
    const [row] = await db().select().from(workItems).innerJoin(projects, eq(projects.id, workItems.projectId)).where(and(eq(projects.id, w.project.id), eq(workItems.summary, "Copy of it")));
    expect(row.work_items.reporterUserId).toBe(w.member.id);
    expect(copy.key).toMatch(/-\d+$/);
    const detail = await getItem(db(), w.memberActor, { projectKey: w.project.key, number: row.work_items.number });
    expect(detail.labels).toEqual(["red"]);
    expect(detail.subtasks.map((s) => s.summary)).toEqual(["Sub"]);
    // Comments, history and work logs stay with the original.
    const comments = await db().execute<{ n: number }>(sql`select count(*)::int as n from item_comments where item_id = ${row.work_items.id}`);
    expect(comments[0].n).toBe(0);
    expect((await history(row.work_items.id)).sort()).toEqual(["created"]);
    // Linked to the original with "clones", and to what the original related to.
    const links = await db().execute<{ built_in: string }>(
      sql`select t.built_in from work_item_links l join link_types t on t.id = l.link_type_id where l.source_item_id = ${row.work_items.id} or l.target_item_id = ${row.work_items.id}`,
    );
    expect(links.map((link) => link.built_in).sort()).toEqual(["clones", "relates"]);
    expect(subtask.itemId).toBeTruthy();

    // A retry with the same key makes one copy.
    const key = randomUUID();
    const first = await cloneItem(db(), w.memberActor, { itemId: original.itemId, summary: "Once", includeSubtasks: false, includeLinks: false, requestKey: key });
    const second = await cloneItem(db(), w.memberActor, { itemId: original.itemId, summary: "Once", includeSubtasks: false, includeLinks: false, requestKey: key });
    expect(second.key).toBe(first.key);
    // Someone who can't view it can't copy it.
    expect(await refusal(cloneItem(db(), w.outsiderActor, { itemId: original.itemId, summary: "x", includeSubtasks: false, includeLinks: false, requestKey: randomUUID() }))).toBe("not_found");
  });
});

describe("moving an item", () => {
  it("gives a new key, redirects the old one, lists what is given up, and moves subtasks along", async () => {
    const w = await world();
    // A second project in another SBU, where the mover is a member too.
    const otherSbu = await createSbuRow([w.member], []);
    const target = await createProjectRow(otherSbu.id, w.admin, "scrum");
    await grantRole(target.id, { type: "sbu", id: otherSbu.id }, "member");
    const component = (await createComponent(db(), w.adminActor, { projectId: w.project.id, details: { name: "Engine", description: "", defaultAssigneeUserId: null } })).componentId;
    const item = await createTestItem(w.adminActor, w.project.id, { summary: "Mover", components: [component] });
    const subtask = await createTestItem(w.adminActor, w.project.id, { parentId: item.itemId });
    await runningSprint(w.adminActor, w.project.id, [item.itemId]);
    await addComment(db(), w.adminActor, { itemId: item.itemId, replyToId: null, body: paragraphDoc("stays"), requestKey: randomUUID() });
    const number = Number(item.key.split("-")[1]);

    const preview = await previewMove(db(), w.memberActor, { itemId: item.itemId, targetProjectId: target.id });
    expect(preview.blocked).toBeNull();
    expect(preview.subtasks).toBe(1);
    expect(preview.drops.map((drop) => drop.kind)).toEqual(expect.arrayContaining(["component", "sprint"]));

    // Needs "create items" in the target; an outsider can't even see the item.
    expect(await refusal(moveItem(db(), w.outsiderActor, { itemId: item.itemId, targetProjectId: target.id, requestKey: randomUUID() }))).toBe("not_found");
    const requestKey = randomUUID();
    const moved = await moveItem(db(), w.memberActor, { itemId: item.itemId, targetProjectId: target.id, requestKey });
    expect(moved.key.startsWith(`${target.key}-`)).toBe(true);
    // A retry moves it once.
    expect((await moveItem(db(), w.memberActor, { itemId: item.itemId, targetProjectId: target.id, requestKey })).key).toBe(moved.key);

    // The item kept its ID, history and comments, lost its sprint and component, and its subtask came along.
    const [after] = await db().select().from(workItems).where(eq(workItems.id, item.itemId));
    expect(after.projectId).toBe(target.id);
    expect(after.sprintId).toBeNull();
    const [sub] = await db().select().from(workItems).where(eq(workItems.id, subtask.itemId));
    expect(sub.projectId).toBe(target.id);
    expect(sub.parentId).toBe(item.itemId);
    expect(await history(item.itemId)).toEqual(expect.arrayContaining(["created", "moved", "components", "sprint"]));
    const [{ n }] = await db().execute<{ n: number }>(sql`select count(*)::int as n from item_comments where item_id = ${item.itemId} and project_id = ${target.id}`);
    expect(n).toBe(1);

    // The old key leads to it for a reader, shown with its new key; for a stranger it is like no key at all.
    const viaOld = await getItem(db(), w.memberActor, { projectKey: w.project.key, number });
    expect(viaOld.key).toBe(moved.key);
    const never = await refusal(getItem(db(), w.outsiderActor, { projectKey: uniqueKey(), number: 1 }));
    expect(await refusal(getItem(db(), w.outsiderActor, { projectKey: w.project.key, number }))).toBe(never);
    expect(await db().select().from(itemKeyHistory).where(eq(itemKeyHistory.itemId, item.itemId))).toHaveLength(1);
    // Numbers aren't reused: the next item in the old project gets a later number.
    const next = await createTestItem(w.adminActor, w.project.id);
    expect(Number(next.key.split("-")[1])).toBeGreaterThan(number + 1);
    expect(await refusal(moveItem(db(), w.memberActor, { itemId: subtask.itemId, targetProjectId: w.project.id, requestKey: randomUUID() }))).toBe("not_possible");
  });

  it("is refused without permission in the target, into an archived project and for a missing type", async () => {
    const w = await world();
    const otherSbu = await createSbuRow([], []);
    const target = await createProjectRow(otherSbu.id, w.admin, "basic");
    const item = await createTestItem(w.adminActor, w.project.id);
    // The member holds no role there, so it doesn't exist for them.
    expect(await refusal(moveItem(db(), w.memberActor, { itemId: item.itemId, targetProjectId: target.id, requestKey: randomUUID() }))).toBe("not_found");
    await grantRole(target.id, { type: "user", id: w.admin.id }, "administrator");
    await archiveProject(db(), w.adminActor, { projectId: target.id });
    expect(await refusal(moveItem(db(), w.adminActor, { itemId: item.itemId, targetProjectId: target.id, requestKey: randomUUID() }))).toBe("archived");
    expect(await refusal(moveItem(db(), w.adminActor, { itemId: item.itemId, targetProjectId: w.project.id, requestKey: randomUUID() }))).toBe("not_possible");
  });
});

describe("deleting an archived project", () => {
  it("is done by an organization admin, without reading the items, and leaves audit rows", async () => {
    const w = await world();
    const items = [];
    for (let n = 0; n < 5; n += 1) items.push(await createTestItem(w.adminActor, w.project.id));
    await addComment(db(), w.adminActor, { itemId: items[0].itemId, replyToId: null, body: paragraphDoc("x"), requestKey: randomUUID() });
    await createComponent(db(), w.adminActor, { projectId: w.project.id, details: { name: "Gone", description: "", defaultAssigneeUserId: null } });
    await deleteItem(db(), w.adminActor, { itemId: items[1].itemId, confirmKey: items[1].key });

    // Only an archived project, only by someone who may delete projects, only with the key typed.
    expect(await refusal(deleteProject(db(), w.orgAdminActor, { projectId: w.project.id, confirmKey: w.project.key }))).toBe("not_possible");
    await archiveProject(db(), w.adminActor, { projectId: w.project.id });
    expect(await refusal(deleteProject(db(), w.adminActor, { projectId: w.project.id, confirmKey: w.project.key }))).toBe("forbidden");
    expect(await refusal(deleteProject(db(), w.outsiderActor, { projectId: w.project.id, confirmKey: w.project.key }))).toBe("forbidden");
    expect(await refusal(deleteProject(db(), w.orgAdminActor, { projectId: w.project.id, confirmKey: "WRONG" }))).toBe("validation_failed");

    // What the organization admin sees: key, name, SBU, a count. They can't open any item.
    const listed = (await listArchivedProjects(db(), w.orgAdminActor)).find((p) => p.id === w.project.id)!;
    expect(listed.items).toBe(5);
    expect(Object.keys(listed).sort()).toEqual(["archivedAt", "deleting", "id", "items", "key", "name", "sbuName"]);
    expect(await refusal(getItem(db(), w.orgAdminActor, { id: items[0].itemId }))).toBe("not_found");
    expect(await refusal(listArchivedProjects(db(), w.adminActor))).toBe("forbidden");

    const { jobId } = await deleteProject(db(), w.orgAdminActor, { projectId: w.project.id, confirmKey: w.project.key.toLowerCase() });
    // Asking again while it waits queues no second job.
    expect((await deleteProject(db(), w.orgAdminActor, { projectId: w.project.id, confirmKey: w.project.key })).jobId).toBe(jobId);
    for (let round = 0; round < 10; round += 1) await runJobs(db(), jobKinds, { kinds: ["projects.delete"], limit: 20 });

    expect(await db().select({ id: projects.id }).from(projects).where(eq(projects.id, w.project.id))).toEqual([]);
    expect(await db().select({ id: workItems.id }).from(workItems).where(inArray(workItems.id, items.map((i) => i.itemId)))).toEqual([]);
    expect(await db().select({ id: workItemHistory.id }).from(workItemHistory).where(inArray(workItemHistory.itemId, items.map((i) => i.itemId)))).toEqual([]);
    const events = await db().select().from(auditEvents).where(and(eq(auditEvents.event, "projects.deleted"), eq(auditEvents.targetId, w.project.id)));
    expect(events).toHaveLength(1);
    expect(events[0].details).toEqual({ key: w.project.key, items: 5 });
    // Audit about its items and the project stays.
    const kept = await db().select({ event: auditEvents.event }).from(auditEvents).where(eq(auditEvents.targetId, w.project.id));
    expect(kept.map((row) => row.event)).toEqual(expect.arrayContaining(["projects.archived", "projects.deleted"]));
  });
});
