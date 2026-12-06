import { randomUUID } from "node:crypto";

import { and, eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { getDatabase } from "@/db";
import {
  auditEvents,
  backgroundJobs,
  projectVersions,
  workflowStatuses,
  workflows,
  workItemHistory,
  workItems,
} from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import { jobKinds } from "@/infrastructure/jobs/job-kinds";
import { runJobs } from "@/infrastructure/jobs/run-jobs";
import type { Actor } from "@/modules/permissions/authorize";
import {
  changeVersionState,
  createComponent,
  createVersion,
  deleteComponent,
  deleteVersion,
  getVersion,
  listComponents,
  listVersions,
  ReleaseRefusedError,
  updateComponent,
  updateVersion,
  VERSION_MOVE_JOB,
} from "@/modules/releases/releases";
import { searchItems } from "@/modules/search/item-search";
import { getItem, listItemHistory, updateItemField } from "@/modules/work-items/work-items";
import { BULK_EDIT_JOB, getBulkEdit, getBulkEditOptions, startBulkEdit } from "@/workflows/bulk-edit";
import { releaseVersion } from "@/workflows/release-version";

import { actorFor, auditOf, createUser } from "../../helpers/accounts";
import { createTestItem } from "../../helpers/items";
import { createProjectRow, createSbuRow, grantRole } from "../../helpers/projects";

// Releases and components (Phase 15, areas 1.5 and 13) against PostgreSQL.

const db = () => getDatabase();

async function person(name?: string) {
  const user = await createUser(name ? { name } : {});
  return { user, actor: await actorFor(user) };
}
type Person = Awaited<ReturnType<typeof person>>;

async function code(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
    return "done";
  } catch (error) {
    if (error instanceof ReleaseRefusedError) return error.reason;
    if (error instanceof AppError) return error.code;
    throw error;
  }
}

const noDates: { description: string; startDate: string | null; releaseDate: string | null } = {
  description: "",
  startDate: null,
  releaseDate: null,
};

async function version(actor: Actor, projectId: string, name: string, extra: Partial<typeof noDates> = {}) {
  return (await createVersion(db(), actor, { projectId, details: { name, ...noDates, ...extra } })).versionId;
}

async function component(actor: Actor, projectId: string, name: string, defaultAssigneeUserId: string | null = null) {
  return (
    await createComponent(db(), actor, { projectId, details: { name, description: "", defaultAssigneeUserId } })
  ).componentId;
}

async function versionRow(versionId: string) {
  const [row] = await db().select().from(projectVersions).where(eq(projectVersions.id, versionId));
  return row;
}

/** Sets an item's status for the test's setup, by category. */
async function setCategory(projectId: string, itemId: string, category: "todo" | "in_progress" | "done") {
  const [status] = await db()
    .select({ id: workflowStatuses.id })
    .from(workflowStatuses)
    .innerJoin(workflows, eq(workflows.id, workflowStatuses.workflowId))
    .where(
      and(
        eq(workflows.projectId, projectId),
        eq(workflowStatuses.category, category),
        sql`${workflowStatuses.removedAt} is null`,
      ),
    )
    .limit(1);
  await db().update(workItems).set({ statusId: status.id }).where(eq(workItems.id, itemId));
}

async function setList(actor: Actor, itemId: string, field: "components" | "fixVersions" | "affectsVersions", value: string[], shown: string[] = []) {
  return updateItemField(db(), actor, { itemId, field, shown, value });
}

async function keys(actor: Actor, text: string): Promise<string[]> {
  const result = await searchItems(db(), actor, { text: `${text} order by key asc` });
  if (result.outcome === "error") throw new Error(result.problem.message);
  return result.rows.map((row) => row.key);
}

async function itemAssignee(itemId: string) {
  const [row] = await db().select({ assignee: workItems.assigneeUserId }).from(workItems).where(eq(workItems.id, itemId));
  return row.assignee;
}

let lead: Person;
let ana: Person;
let viewer: Person;
let stranger: Person;
let sbuId: string;
let projectA: { id: string; key: string };
let projectB: { id: string; key: string };

beforeAll(async () => {
  lead = await person("Lea Lead");
  ana = await person("Ana Ames");
  viewer = await person("Vic Viewer");
  stranger = await person("Stan Stranger");
  sbuId = (await createSbuRow([ana.user], [lead.user])).id;
  projectA = await createProjectRow(sbuId, lead.user);
  projectB = await createProjectRow(sbuId, lead.user);
  for (const project of [projectA, projectB]) {
    await grantRole(project.id, { type: "user", id: lead.user.id }, "administrator");
    await grantRole(project.id, { type: "user", id: ana.user.id }, "member");
  }
  await grantRole(projectA.id, { type: "user", id: viewer.user.id }, "viewer");
});

describe("components (1.5, D1 to D5)", () => {
  it("are managed by project administrators, with names unique per project regardless of case", async () => {
    const web = await component(lead.actor, projectA.id, "Web");
    expect(await code(() => component(lead.actor, projectA.id, " web "))).toBe("name-taken");
    expect(await code(() => component(ana.actor, projectA.id, "API"))).not.toBe("done");
    expect(await code(() => component(stranger.actor, projectA.id, "API"))).toBe("not_found");
    // The same name in another project is fine.
    await component(lead.actor, projectB.id, "Web");
    const list = await listComponents(db(), ana.actor, { projectKey: projectA.key });
    expect(list.mayManage).toBe(false);
    expect(list.components.map((c) => c.id)).toContain(web);
    expect(await code(() => listComponents(db(), stranger.actor, { projectKey: projectA.key }))).toBe("not_found");
  });

  it("needs a default assignee who can be assigned items in the project", async () => {
    expect(await code(() => component(lead.actor, projectA.id, "Viewers", viewer.user.id))).toBe("validation_failed");
    expect(await code(() => component(lead.actor, projectA.id, "Strangers", stranger.user.id))).toBe("validation_failed");
    const id = await component(lead.actor, projectA.id, "Billing", ana.user.id);
    const row = (await listComponents(db(), lead.actor, { projectKey: projectA.key })).components.find((c) => c.id === id)!;
    expect(row.defaultAssignee).toEqual({ id: ana.user.id, name: "Ana Ames", assignable: true });
    expect(await code(() => updateComponent(db(), lead.actor, { componentId: id, expectedVersion: 99, details: { name: "Billing", description: "", defaultAssigneeUserId: null } }))).toBe("conflict");
  });

  it("assigns a new item to the first component's default assignee by name, unless someone is chosen (D2, D3)", async () => {
    const zed = await component(lead.actor, projectA.id, "Zed parts", lead.user.id);
    const alpha = await component(lead.actor, projectA.id, "Alpha parts", ana.user.id);
    const auto = await createTestItem(ana.actor, projectA.id, { components: [zed, alpha] });
    expect(await itemAssignee(auto.itemId)).toBe(ana.user.id);
    const chosen = await createTestItem(ana.actor, projectA.id, { components: [alpha], assigneeUserId: lead.user.id });
    expect(await itemAssignee(chosen.itemId)).toBe(lead.user.id);
    // A later component change never reassigns (D2).
    const plain = await createTestItem(ana.actor, projectA.id);
    await setList(ana.actor, plain.itemId, "components", [alpha]);
    expect(await itemAssignee(plain.itemId)).toBeNull();
  });

  it("can be deleted only when no item uses it, and history still names it (D5)", async () => {
    const used = await component(lead.actor, projectA.id, "Used part");
    const item = await createTestItem(ana.actor, projectA.id);
    await setList(ana.actor, item.itemId, "components", [used]);
    expect(await code(() => deleteComponent(db(), lead.actor, { componentId: used, expectedVersion: 1 }))).toBe("in-use");
    await setList(ana.actor, item.itemId, "components", [], [used]);
    await deleteComponent(db(), lead.actor, { componentId: used, expectedVersion: 1 });
    expect(await auditOf(used)).toEqual(["components.deleted"]);
    const history = await listItemHistory(db(), ana.actor, item.itemId);
    expect(history.map((entry) => [entry.field, entry.from, entry.to])).toContainEqual(["components", ["Used part (deleted)"], []]);
    // A deleted one can't be chosen again, and its name is free.
    expect(await code(() => setList(ana.actor, item.itemId, "components", [used]))).toBe("validation_failed");
    await component(lead.actor, projectA.id, "Used part");
  });
});

describe("versions (13.1, 13.5, D6 to D9)", () => {
  it("are managed with releases.manage, ordered by release date", async () => {
    const later = await version(lead.actor, projectA.id, "Later 2.0", { releaseDate: "2099-02-01" });
    const sooner = await version(lead.actor, projectA.id, "Sooner 1.0", { releaseDate: "2099-01-01" });
    expect(await code(() => version(lead.actor, projectA.id, "LATER 2.0"))).toBe("name-taken");
    expect(await code(() => version(ana.actor, projectA.id, "Ana's"))).not.toBe("done");
    expect(await code(() => version(lead.actor, projectA.id, "Bad dates", { startDate: "2099-02-02", releaseDate: "2099-02-01" }))).toBe(
      "validation_failed",
    );
    const list = await listVersions(db(), viewer.actor, { projectKey: projectA.key });
    const names = list.versions.map((v) => v.id);
    expect(names.indexOf(sooner)).toBeLessThan(names.indexOf(later));
    expect(list.mayManage).toBe(false);
    await updateVersion(db(), lead.actor, {
      versionId: sooner,
      expectedVersion: 1,
      details: { name: "Sooner 1.0", description: "First", startDate: null, releaseDate: "2099-01-02" },
    });
    expect((await versionRow(sooner)).description).toBe("First");
  });

  it("are archived only once released, and unarchive back to released (D9)", async () => {
    const id = await version(lead.actor, projectA.id, "Life 1");
    expect(await code(() => changeVersionState(db(), lead.actor, { versionId: id, expectedVersion: 1, step: "archive" }))).toBe("state");
    await releaseVersion(db(), lead.actor, { versionId: id, expectedVersion: 1, releaseDate: "2026-12-01", moveTo: null, requestKey: randomUUID() });
    expect((await versionRow(id)).state).toBe("released");
    await changeVersionState(db(), lead.actor, { versionId: id, expectedVersion: 2, step: "archive" });
    await changeVersionState(db(), lead.actor, { versionId: id, expectedVersion: 3, step: "unarchive" });
    await changeVersionState(db(), lead.actor, { versionId: id, expectedVersion: 4, step: "unrelease" });
    const row = await versionRow(id);
    expect(row.state).toBe("unreleased");
    expect(row.releasedAt).toBeNull();
    expect(await auditOf(id)).toEqual(
      expect.arrayContaining(["versions.released", "versions.archived", "versions.unarchived", "versions.unreleased"]),
    );
    // Audit rows carry IDs, never names (README rules).
    const details = await db().select({ details: auditEvents.details }).from(auditEvents).where(eq(auditEvents.targetId, id));
    expect(JSON.stringify(details)).not.toContain("Life 1");
  });

  it("can't be chosen once archived, and can't be deleted while in use (D8, D11)", async () => {
    const used = await version(lead.actor, projectA.id, "Used 1");
    const archived = await version(lead.actor, projectA.id, "Old 0.9");
    await releaseVersion(db(), lead.actor, { versionId: archived, expectedVersion: 1, releaseDate: "2026-12-01", moveTo: null, requestKey: randomUUID() });
    await changeVersionState(db(), lead.actor, { versionId: archived, expectedVersion: 2, step: "archive" });
    const item = await createTestItem(ana.actor, projectA.id);
    expect(await code(() => setList(ana.actor, item.itemId, "fixVersions", [archived]))).toBe("validation_failed");
    await setList(ana.actor, item.itemId, "fixVersions", [used]);
    expect(await code(() => deleteVersion(db(), lead.actor, { versionId: used, expectedVersion: 1 }))).toBe("in-use");
    const unused = await version(lead.actor, projectA.id, "Unused 1");
    await deleteVersion(db(), lead.actor, { versionId: unused, expectedVersion: 1 });
    expect(await code(() => getVersion(db(), lead.actor, { projectKey: projectA.key, versionId: unused }))).toBe("not_found");
  });

  it("refuses another project's versions and components on an item", async () => {
    const other = await version(lead.actor, projectB.id, "B only");
    const otherPart = await component(lead.actor, projectB.id, "B part");
    const item = await createTestItem(ana.actor, projectA.id);
    expect(await code(() => setList(ana.actor, item.itemId, "fixVersions", [other]))).toBe("validation_failed");
    expect(await code(() => setList(ana.actor, item.itemId, "components", [otherPart]))).toBe("validation_failed");
    expect(await code(() => setList(viewer.actor, item.itemId, "components", []))).not.toBe("done");
  });

  it("gives subtasks no versions of their own: they show their parent's (D11)", async () => {
    const id = await version(lead.actor, projectA.id, "Parented 1");
    const parent = await createTestItem(ana.actor, projectA.id);
    const subtask = await createTestItem(ana.actor, projectA.id, { parentId: parent.itemId });
    expect(await code(() => setList(ana.actor, subtask.itemId, "fixVersions", [id]))).toBe("validation_failed");
    await setList(ana.actor, parent.itemId, "fixVersions", [id]);
    const shown = await getItem(db(), ana.actor, { id: subtask.itemId });
    expect(shown.releases.fixVersions.map((v) => v.name)).toEqual(["Parented 1"]);
    expect(await keys(ana.actor, `fix version = "Parented 1"`)).toEqual([parent.key, subtask.key].sort());
  });
});

describe("progress, items and release notes (13.4, D16 to D18)", () => {
  it("count only the items the reader can see", async () => {
    const id = await version(lead.actor, projectA.id, "Seen 1");
    const open = await createTestItem(ana.actor, projectA.id, { summary: "Open one" });
    const done = await createTestItem(ana.actor, projectA.id, { summary: "Finished one" });
    const hidden = await createTestItem(lead.actor, projectA.id, {
      summary: "Secret finished",
      restriction: { userIds: [lead.user.id], groupIds: [] },
    });
    for (const item of [open, done, hidden]) await setList(lead.actor, item.itemId, "fixVersions", [id]);
    await setCategory(projectA.id, done.itemId, "done");
    await setCategory(projectA.id, hidden.itemId, "done");

    const forAna = await getVersion(db(), ana.actor, { projectKey: projectA.key, versionId: id });
    expect(forAna.progress).toMatchObject({ total: 2, done: 1, percentDone: 50 });
    expect(forAna.items.map((item) => item.key).sort()).toEqual([open.key, done.key].sort());
    expect(JSON.stringify(forAna.notes)).not.toContain("Secret");
    expect(forAna.moveTargets).toEqual([]);
    const forLead = await getVersion(db(), lead.actor, { projectKey: projectA.key, versionId: id });
    expect(forLead.progress).toMatchObject({ total: 3, done: 2 });
    expect(JSON.stringify(forLead.notes)).toContain("Secret finished");
    const listed = (await listVersions(db(), ana.actor, { projectKey: projectA.key })).versions.find((v) => v.id === id)!;
    expect(listed.progress.total).toBe(2);
    expect(await code(() => getVersion(db(), stranger.actor, { projectKey: projectA.key, versionId: id }))).toBe("not_found");
    // A version from another project at this address is missing, the same as a made-up one.
    expect(await code(() => getVersion(db(), lead.actor, { projectKey: projectB.key, versionId: id }))).toBe("not_found");
  });
});

describe("releasing (13.3, D14, D15, C2)", () => {
  it("releases at once and moves every unfinished item, hidden ones too, in a job", async () => {
    const from = await version(lead.actor, projectA.id, "Move 1");
    const to = await version(lead.actor, projectA.id, "Move 2");
    const open = await createTestItem(ana.actor, projectA.id);
    const done = await createTestItem(ana.actor, projectA.id);
    const hidden = await createTestItem(lead.actor, projectA.id, { restriction: { userIds: [lead.user.id], groupIds: [] } });
    for (const item of [open, done, hidden]) await setList(lead.actor, item.itemId, "fixVersions", [from]);
    await setCategory(projectA.id, done.itemId, "done");

    expect(await code(() => releaseVersion(db(), lead.actor, { versionId: from, expectedVersion: 1, releaseDate: "2026-12-01", moveTo: from, requestKey: randomUUID() }))).toBe(
      "validation_failed",
    );
    expect(await code(() => releaseVersion(db(), ana.actor, { versionId: from, expectedVersion: 1, releaseDate: "2026-12-01", moveTo: to, requestKey: randomUUID() }))).not.toBe(
      "done",
    );
    const requestKey = randomUUID();
    const input = { versionId: from, expectedVersion: 1, releaseDate: "2026-12-01", moveTo: to, requestKey };
    const result = await releaseVersion(db(), lead.actor, input);
    expect(result.jobId).toBeDefined();
    // A retry with the same key gives the same answer and queues nothing more.
    expect(await releaseVersion(db(), lead.actor, input)).toEqual(result);
    expect((await versionRow(from)).state).toBe("released");
    const moving = await getVersion(db(), lead.actor, { projectKey: projectA.key, versionId: to });
    expect(moving.moving).toEqual({ direction: "in", otherName: "Move 1" });
    // Busy until the move ends (C2).
    expect(await code(() => deleteVersion(db(), lead.actor, { versionId: to, expectedVersion: 1 }))).not.toBe("done");

    await runJobs(db(), jobKinds, { kinds: [VERSION_MOVE_JOB], limit: 5, maxMilliseconds: 60_000, maxBatches: 100 });
    const [job] = await db().select().from(backgroundJobs).where(eq(backgroundJobs.id, result.jobId!));
    expect(job.status).toBe("succeeded");
    expect(await keys(lead.actor, `fix version = "Move 2"`)).toEqual([open.key, hidden.key].sort());
    expect(await keys(lead.actor, `fix version = "Move 1"`)).toEqual([done.key]);
    const history = await db()
      .select({ field: workItemHistory.field })
      .from(workItemHistory)
      .where(and(eq(workItemHistory.itemId, open.itemId), eq(workItemHistory.field, "fixVersions")));
    expect(history.length).toBe(2);
    expect((await getVersion(db(), lead.actor, { projectKey: projectA.key, versionId: to })).moving).toBeNull();
  });

  it("leaves unfinished items when asked, and queues no job", async () => {
    const id = await version(lead.actor, projectA.id, "Leave 1");
    const open = await createTestItem(ana.actor, projectA.id);
    await setList(ana.actor, open.itemId, "fixVersions", [id]);
    const result = await releaseVersion(db(), lead.actor, { versionId: id, expectedVersion: 1, releaseDate: "2026-12-01", moveTo: null, requestKey: randomUUID() });
    expect(result.jobId).toBeUndefined();
    expect(await keys(ana.actor, `fix version = "Leave 1"`)).toEqual([open.key]);
    expect(await code(() => releaseVersion(db(), lead.actor, { versionId: id, expectedVersion: 2, releaseDate: "2026-12-01", moveTo: null, requestKey: randomUUID() }))).toBe(
      "state",
    );
  });
});

describe("filters (D22)", () => {
  it("finds items by component, version name and version state, within what the reader can see", async () => {
    const part = await component(lead.actor, projectA.id, "Filter part");
    const shipped = await version(lead.actor, projectA.id, "Filter 1");
    const planned = await version(lead.actor, projectA.id, "Filter 2");
    const a = await createTestItem(ana.actor, projectA.id, { labels: ["flt15"], components: [part], fixVersions: [shipped] });
    const b = await createTestItem(ana.actor, projectA.id, { labels: ["flt15"], fixVersions: [planned], affectsVersions: [shipped] });
    const c = await createTestItem(ana.actor, projectA.id, { labels: ["flt15"] });
    await releaseVersion(db(), lead.actor, { versionId: shipped, expectedVersion: 1, releaseDate: "2026-12-01", moveTo: null, requestKey: randomUUID() });

    expect(await keys(ana.actor, `label = flt15 and component = "Filter part"`)).toEqual([a.key]);
    expect(await keys(ana.actor, `label = flt15 and component is empty`)).toEqual([b.key, c.key]);
    expect(await keys(ana.actor, `label = flt15 and fix version = released`)).toEqual([a.key]);
    expect(await keys(ana.actor, `label = flt15 and fix version = unreleased`)).toEqual([b.key]);
    expect(await keys(ana.actor, `label = flt15 and affects version = "Filter 1"`)).toEqual([b.key]);
    expect(await keys(ana.actor, `label = flt15 and fix version is empty`)).toEqual([c.key]);
    expect(await keys(ana.actor, `label = flt15 and fix version != "Filter 1"`)).toEqual([b.key, c.key]);

    const result = await searchItems(db(), ana.actor, { text: `label = flt15 order by key asc`, columns: ["key", "component", "fix version", "affects version"] });
    expect(result.outcome === "ok" && result.rows[0]).toMatchObject({ components: ["Filter part"], fixVersions: ["Filter 1"] });

    // A stranger can't learn the names exist.
    const typed = await searchItems(db(), stranger.actor, { text: `fix version = "Filter 1"` });
    expect(typed.outcome).toBe("error");
  });
});

describe("bulk edit (D26)", () => {
  it("adds components and versions in one project, skipping subtasks when versions change", async () => {
    const part = await component(lead.actor, projectA.id, "Bulk part");
    const id = await version(lead.actor, projectA.id, "Bulk 1");
    const parent = await createTestItem(ana.actor, projectA.id);
    const subtask = await createTestItem(ana.actor, projectA.id, { parentId: parent.itemId });
    const options = await getBulkEditOptions(db(), ana.actor, { itemIds: [parent.itemId, subtask.itemId], text: "" });
    expect(options.components.map((c) => c.id)).toContain(part);
    expect(options.versions.map((v) => v.id)).toContain(id);

    const { jobId } = await startBulkEdit(db(), ana.actor, {
      itemIds: [parent.itemId, subtask.itemId],
      text: "",
      changes: [
        { field: "components-add", value: [part] },
        { field: "fixVersions-add", value: [id] },
      ],
      requestKey: randomUUID(),
    });
    await runJobs(db(), jobKinds, { kinds: [BULK_EDIT_JOB], limit: 20, maxMilliseconds: 60_000, maxBatches: 100 });
    const done = await getBulkEdit(db(), ana.actor, jobId);
    expect(done).toMatchObject({ status: "succeeded", changed: 1, skipped: 1, fields: ["components", "fixVersions"] });
    expect(done.skippedItems).toEqual([expect.objectContaining({ key: subtask.key, reason: "subtask-versions" })]);
    // The skipped subtask changes not at all, and still shows its parent's versions.
    expect(await keys(ana.actor, `component = "Bulk part"`)).toEqual([parent.key]);
    expect((await getItem(db(), ana.actor, { id: subtask.itemId })).releases.fixVersions.map((v) => v.name)).toEqual(["Bulk 1"]);

    const other = await createTestItem(ana.actor, projectB.id);
    expect(
      await code(() =>
        startBulkEdit(db(), ana.actor, {
          itemIds: [parent.itemId, other.itemId],
          text: "",
          changes: [{ field: "components-add", value: [part] }],
          requestKey: randomUUID(),
        }),
      ),
    ).toBe("validation_failed");
  });
});
