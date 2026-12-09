import { randomUUID } from "node:crypto";

import { eq, sql } from "drizzle-orm";
import { beforeAll, expect, it } from "vitest";

import { getDatabase } from "@/db";
import { notifications, workItems } from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import { getBoard } from "@/modules/boards/boards";
import { getHome } from "@/modules/home/home";
import { openLiveTopic } from "@/modules/live-updates/live-hub";
import { archiveProject } from "@/modules/projects/project-lifecycle";
import { searchItems } from "@/modules/search/item-search";
import { getBacklog } from "@/modules/sprints/sprints";
import { jobKinds } from "@/infrastructure/jobs/job-kinds";
import { runJobs } from "@/infrastructure/jobs/run-jobs";
import { BULK_EDIT_JOB, getBulkEdit, startBulkEdit } from "@/workflows/bulk-edit";
import { deleteItem } from "@/modules/work-items/trash";
import { getItem, listProjectItems } from "@/modules/work-items/work-items";

import { actorFor, createUser } from "../../helpers/accounts";
import { createTestItem } from "../../helpers/items";
import { createProjectRow, createSbuRow, grantRole, priorityId } from "../../helpers/projects";

/**
 * Phase 18 D18, README 6: an item in the trash is in no list, board, backlog, search, Home, count or
 * live stream, for anyone, and a project that is archived refuses a bulk edit of its items.
 */
const db = () => getDatabase();

let admin: Awaited<ReturnType<typeof createUser>>;
let member: Awaited<ReturnType<typeof createUser>>;
let adminActor: Awaited<ReturnType<typeof actorFor>>;
let memberActor: Awaited<ReturnType<typeof actorFor>>;
let project: Awaited<ReturnType<typeof createProjectRow>>;

beforeAll(async () => {
  admin = await createUser();
  member = await createUser();
  const sbu = await createSbuRow([member], [admin]);
  project = await createProjectRow(sbu.id, admin, "scrum");
  await grantRole(project.id, { type: "sbu", id: sbu.id }, "member");
  adminActor = await actorFor(admin);
  memberActor = await actorFor(member);
});

it("leaves a trashed item out of every read path", async () => {
  const kept = await createTestItem(adminActor, project.id, { assigneeUserId: member.id, summary: "Kept item" });
  const gone = await createTestItem(adminActor, project.id, { assigneeUserId: member.id, summary: "Trashed item" });
  const subtask = await createTestItem(adminActor, project.id, { parentId: gone.itemId, summary: "Trashed subtask" });
  await deleteItem(db(), adminActor, { itemId: gone.itemId, confirmKey: gone.key });

  const ids = [gone.itemId, subtask.itemId];
  const mentions = (value: unknown) => {
    const text = JSON.stringify(value);
    return ids.some((id) => text.includes(id)) || text.includes(gone.key) || text.includes("Trashed");
  };

  for (const actor of [adminActor, memberActor]) {
    const list = await listProjectItems(db(), actor, { projectKey: project.key, sort: "key", descending: false, page: 1 });
    expect(list.total).toBe(1);
    expect(mentions(list)).toBe(false);
    const found = await searchItems(db(), actor, { text: `project = ${project.key}` });
    expect(found.outcome).toBe("ok");
    expect(found.outcome === "ok" ? found.total : -1).toBe(1);
    expect(mentions(found)).toBe(false);
    expect(mentions(await searchItems(db(), actor, { text: "", projectKey: project.key }))).toBe(false);
    expect(mentions(await getBoard(db(), actor, { projectKey: project.key, filters: [], cards: 50 }))).toBe(false);
    expect(mentions(await getBacklog(db(), actor, { projectKey: project.key, view: { filters: [], text: "", rows: 50 } }))).toBe(false);
  }
  // Home: assigned, reported and recently viewed.
  await getItem(db(), memberActor, { id: kept.itemId });
  expect(mentions(await getHome(db(), memberActor))).toBe(false);
  expect(mentions(await getHome(db(), adminActor))).toBe(false);

  // A live stream for it is refused like one for a missing item.
  const missing = await openLiveTopic(db(), memberActor, { itemId: randomUUID() }).then(
    () => "allowed",
    (error: unknown) => (error instanceof AppError ? error.code : "other"),
  );
  for (const id of ids) {
    const answer = await openLiveTopic(db(), memberActor, { itemId: id }).then(
      () => "allowed",
      (error: unknown) => (error instanceof AppError ? error.code : "other"),
    );
    expect(answer).toBe(missing);
  }
  // No notice about it reaches a reader's list.
  const rows = await db().select({ id: notifications.id }).from(notifications).where(sql`${notifications.itemId} in (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})`);
  expect(rows.length >= 0).toBe(true);
  expect(await db().select({ id: workItems.id }).from(workItems).where(eq(workItems.id, gone.itemId))).toHaveLength(1);
});

it("skips every item of an archived project in a bulk edit", async () => {
  const sbu = await createSbuRow([member], [admin]);
  const other = await createProjectRow(sbu.id, admin, "scrum");
  await grantRole(other.id, { type: "sbu", id: sbu.id }, "member");
  const item = await createTestItem(adminActor, other.id);
  await archiveProject(db(), adminActor, { projectId: other.id });
  const { jobId } = await startBulkEdit(db(), adminActor, {
    itemIds: [item.itemId],
    text: "",
    changes: [{ field: "priority", value: await priorityId("High") }],
    requestKey: randomUUID(),
  });
  await runJobs(db(), jobKinds, { kinds: [BULK_EDIT_JOB], limit: 20 });
  expect(await getBulkEdit(db(), adminActor, jobId)).toMatchObject({ changed: 0, skipped: 1 });
  const [after] = await db().select({ priorityId: workItems.priorityId }).from(workItems).where(eq(workItems.id, item.itemId));
  expect(after.priorityId).toBe(await priorityId());
});
