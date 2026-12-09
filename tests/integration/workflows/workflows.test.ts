import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { and, asc, eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { getDatabase } from "@/db";
import {
  auditEvents,
  backgroundJobs,
  resolutions,
  workflows,
  workflowStatuses,
  workflowVersions,
  workItemHistory,
  workItems,
} from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import { claimNextJob, deleteOldFinishedJobs, runBatch, runJobs } from "@/infrastructure/jobs/run-jobs";
import { jobKinds } from "@/infrastructure/jobs/job-kinds";
import { spacedRanks } from "@/modules/boards/rank";
import type { Actor } from "@/modules/permissions/authorize";
import { getItem, listItemHistory, listProjectItems, updateItemField } from "@/modules/work-items/work-items";
import { STATUS_MOVE_JOB } from "@/modules/workflows/status-move-job";
import { STATUS_MOVE_BATCH, type WorkflowDefinition } from "@/modules/workflows/workflow-rules";
import {
  discardWorkflowDraft,
  getWorkflow,
  publishWorkflow,
  restartStatusMove,
  saveWorkflowDraft,
} from "@/modules/workflows/workflows";
import { TransitionRefusedError, transitionItem, type TransitionRefusal } from "@/workflows/transition-item";

import { actorFor, createUser } from "../../helpers/accounts";
import { createTestItem, paragraphDoc } from "../../helpers/items";
import { createProjectRow, createSbuRow, grantRole } from "../../helpers/projects";

const db = () => getDatabase();

async function person() {
  const user = await createUser();
  return { user, actor: await actorFor(user) };
}

let admin: Awaited<ReturnType<typeof person>>;
let member: Awaited<ReturnType<typeof person>>;
let viewer: Awaited<ReturnType<typeof person>>;
let sbuId: string;

beforeAll(async () => {
  admin = await person();
  member = await person();
  viewer = await person();
  sbuId = (await createSbuRow([member.user], [admin.user])).id;
});

/** A new project of this template, with the SBU as Members and a direct Viewer. */
async function project(template: "scrum" | "kanban" | "basic" = "basic") {
  const row = await createProjectRow(sbuId, admin.user, template);
  await grantRole(row.id, { type: "sbu", id: sbuId }, "member");
  await grantRole(row.id, { type: "user", id: viewer.user.id }, "viewer");
  return row;
}

async function workflowOf(projectKey: string) {
  return getWorkflow(db(), admin.actor, { projectKey });
}

const statusId = (workflow: { published: WorkflowDefinition }, name: string) =>
  workflow.published.statuses.find((status) => status.name === name)!.id;

async function currentStatus(itemId: string) {
  const [row] = await db()
    .select({ statusId: workItems.statusId, resolutionId: workItems.resolutionId, version: workItems.version })
    .from(workItems)
    .where(eq(workItems.id, itemId));
  return row;
}

async function move(actor: Actor, itemId: string, toStatusId: string, options: { resolutionId?: string | null; requestKey?: string } = {}) {
  const { statusId: shown } = await currentStatus(itemId);
  return transitionItem(db(), actor, {
    itemId,
    shownStatusId: shown,
    toStatusId,
    resolutionId: options.resolutionId ?? null,
    requestKey: options.requestKey ?? randomUUID(),
  });
}

async function refusal(run: () => Promise<unknown>): Promise<TransitionRefusal | string> {
  try {
    await run();
    return "moved";
  } catch (error) {
    if (error instanceof TransitionRefusedError) return error.refusal;
    if (error instanceof AppError) return error.code;
    throw error;
  }
}

async function resolutionId(name: string) {
  const [row] = await db().select({ id: resolutions.id }).from(resolutions).where(eq(resolutions.name, name));
  return row.id;
}

async function publish(projectId: string, definition: WorkflowDefinition, moves: Record<string, string> = {}) {
  const [row] = await db().select({ version: workflows.version }).from(workflows).where(eq(workflows.projectId, projectId));
  return publishWorkflow(db(), admin.actor, { projectId, expectedVersion: row.version, definition, moves });
}

const runMoves = () => runJobs(db(), jobKinds, { kinds: [STATUS_MOVE_JOB], limit: 5 });

describe("new projects and items", () => {
  it("gives each template its starter as version 1, and new items the initial status (D4, D5)", async () => {
    for (const [template, first] of [
      ["scrum", "Backlog"],
      ["kanban", "Backlog"],
      ["basic", "To do"],
    ] as const) {
      const row = await project(template);
      const workflow = await workflowOf(row.key);
      expect(workflow.publishedVersion).toBe(1);
      expect(workflow.published.statuses[0].name).toBe(first);
      expect(workflow.published.initial).toBe(workflow.published.statuses[0].id);
      const { itemId } = await createTestItem(member.actor, row.id);
      const item = await getItem(db(), member.actor, { id: itemId });
      expect(item.status).toMatchObject({ name: first, category: "todo", removed: false });
      expect(item.resolution).toBeNull();
    }
  });

  it("lists items with their status and sorts them in workflow order (D18)", async () => {
    const row = await project();
    const workflow = await workflowOf(row.key);
    const first = await createTestItem(member.actor, row.id);
    const second = await createTestItem(member.actor, row.id);
    await move(member.actor, first.itemId, statusId(workflow, "Done"));
    const list = await listProjectItems(db(), member.actor, {
      projectKey: row.key,
      sort: "status",
      descending: false,
      page: 1,
    });
    expect(list.items.map((item) => [item.id, item.statusName, item.statusCategory])).toEqual([
      [second.itemId, "To do", "todo"],
      [first.itemId, "Done", "done"],
    ]);
  });
});

describe("the transition command (D11)", () => {
  it("moves through from-any transitions, writes history and keeps the resolution rules (3.6, D10)", async () => {
    const row = await project();
    const workflow = await workflowOf(row.key);
    const { itemId } = await createTestItem(member.actor, row.id);
    const before = await currentStatus(itemId);

    await move(member.actor, itemId, statusId(workflow, "In progress"));
    let now = await currentStatus(itemId);
    expect(now).toMatchObject({ statusId: statusId(workflow, "In progress"), resolutionId: null });
    expect(now.version).toBe(before.version + 1);

    // Into Done without a choice gives the default; then leaving Done clears it.
    await move(member.actor, itemId, statusId(workflow, "Done"));
    expect((await currentStatus(itemId)).resolutionId).toBe(await resolutionId("Done"));
    await move(member.actor, itemId, statusId(workflow, "To do"));
    expect((await currentStatus(itemId)).resolutionId).toBeNull();
    // A chosen resolution is kept.
    await move(member.actor, itemId, statusId(workflow, "Done"), { resolutionId: await resolutionId("Won't do") });
    now = await currentStatus(itemId);
    expect(now.resolutionId).toBe(await resolutionId("Won't do"));

    const item = await getItem(db(), member.actor, { id: itemId });
    expect(item.status.name).toBe("Done");
    expect(item.resolution?.name).toBe("Won't do");

    const history = await listItemHistory(db(), member.actor, itemId);
    const moves = history.filter((entry) => entry.field === "status").map((entry) => [entry.from, entry.to]);
    expect(moves).toEqual([
      ["To do", "Done"],
      ["Done", "To do"],
      ["In progress", "Done"],
      ["To do", "In progress"],
    ]);
    const resolved = history.filter((entry) => entry.field === "resolution").map((entry) => [entry.from, entry.to]);
    expect(resolved).toEqual([
      [null, "Won't do"],
      ["Done", null],
      [null, "Done"],
    ]);
  });

  it("refuses a resolution outside Done, or one that isn't the organization's", async () => {
    const row = await project();
    const workflow = await workflowOf(row.key);
    const { itemId } = await createTestItem(member.actor, row.id);
    expect(
      await refusal(async () =>
        move(member.actor, itemId, statusId(workflow, "In progress"), { resolutionId: await resolutionId("Duplicate") }),
      ),
    ).toBe("validation_failed");
    expect(
      await refusal(() => move(member.actor, itemId, statusId(workflow, "Done"), { resolutionId: randomUUID() })),
    ).toBe("validation_failed");
    expect((await currentStatus(itemId)).statusId).toBe(statusId(workflow, "To do"));
  });

  it("refuses a stale status with the current one, and moves nothing", async () => {
    const row = await project();
    const workflow = await workflowOf(row.key);
    const { itemId } = await createTestItem(member.actor, row.id);
    const shown = statusId(workflow, "To do");
    await move(admin.actor, itemId, statusId(workflow, "In progress"));
    const result = await refusal(() =>
      transitionItem(db(), member.actor, {
        itemId,
        shownStatusId: shown,
        toStatusId: statusId(workflow, "Done"),
        resolutionId: null,
        requestKey: randomUUID(),
      }),
    );
    expect(result).toEqual({ reason: "stale", currentStatusId: statusId(workflow, "In progress") });
    expect((await currentStatus(itemId)).statusId).toBe(statusId(workflow, "In progress"));
  });

  it("moves once for a retried request (D12), and lets a refused key be used again", async () => {
    const row = await project();
    const workflow = await workflowOf(row.key);
    const { itemId } = await createTestItem(member.actor, row.id);
    const shown = statusId(workflow, "To do");
    const request = {
      itemId,
      shownStatusId: shown,
      toStatusId: statusId(workflow, "In progress"),
      resolutionId: null,
      requestKey: randomUUID(),
    };
    await Promise.all([transitionItem(db(), member.actor, request), transitionItem(db(), member.actor, request)]);
    await transitionItem(db(), member.actor, request);
    const rows = await db()
      .select()
      .from(workItemHistory)
      .where(and(eq(workItemHistory.itemId, itemId), eq(workItemHistory.field, "status")));
    expect(rows).toHaveLength(1);
    // The same key with other input is a conflict.
    expect(await refusal(() => transitionItem(db(), member.actor, { ...request, toStatusId: statusId(workflow, "Done") }))).toBe(
      "conflict",
    );
  });

  it("follows the workflow's transitions, extra permission and required fields (3.4, 3.5)", async () => {
    const row = await project();
    const start = await workflowOf(row.key);
    const [todo, doing, done] = ["To do", "In progress", "Done"].map((name) => statusId(start, name));
    await publish(row.id, {
      initial: todo,
      statuses: start.published.statuses,
      transitions: [
        { from: todo, to: doing, name: "Start", permission: null, requiredFields: ["assignee"] },
        { from: doing, to: done, name: "", permission: "project.administer", requiredFields: [] },
        { from: null, to: todo, name: "Reopen", permission: null, requiredFields: ["description", "labels", "dueDate"] },
      ],
    });
    const { itemId } = await createTestItem(member.actor, row.id);

    expect(await refusal(() => move(member.actor, itemId, done))).toEqual({ reason: "no-transition" });
    expect(await refusal(() => move(member.actor, itemId, todo))).toEqual({ reason: "no-transition" });
    expect(await refusal(() => move(member.actor, itemId, doing))).toEqual({ reason: "fields", fields: ["assignee"] });

    // The screen lists the move with what it needs.
    let item = await getItem(db(), member.actor, { id: itemId });
    expect(item.moves.map((m) => [m.name, m.label, m.missing])).toEqual([["In progress", "Start", ["assignee"]]]);

    await updateItemField(db(), member.actor, { itemId, field: "assignee", shown: null, value: member.user.id });
    await move(member.actor, itemId, doing);

    // Only people with the extra permission see or make the next move.
    item = await getItem(db(), member.actor, { id: itemId });
    expect(item.moves.map((m) => m.name)).toEqual(["To do"]);
    expect(await refusal(() => move(member.actor, itemId, done))).toEqual({
      reason: "permission",
      permission: "project.administer",
    });
    expect((await getItem(db(), admin.actor, { id: itemId })).moves.map((m) => m.name)).toEqual(["To do", "Done"]);
    await move(admin.actor, itemId, done);

    expect(await refusal(() => move(member.actor, itemId, todo))).toEqual({
      reason: "fields",
      fields: ["description", "labels", "dueDate"],
    });
    await updateItemField(db(), member.actor, { itemId, field: "dueDate", shown: null, value: "2027-02-01" });
    await updateItemField(db(), member.actor, { itemId, field: "labels", shown: [], value: ["urgent"] });
    await updateItemField(db(), member.actor, { itemId, field: "description", shown: null, value: paragraphDoc("Why") });
    await move(member.actor, itemId, todo);
    expect((await currentStatus(itemId)).resolutionId).toBeNull();
  });

  it("needs 'transition items' on the item; a viewer can't and a restricted item stays hidden", async () => {
    const row = await project();
    const workflow = await workflowOf(row.key);
    const { itemId } = await createTestItem(member.actor, row.id);
    expect(await refusal(() => move(viewer.actor, itemId, statusId(workflow, "Done")))).toBe("forbidden");
    expect((await getItem(db(), viewer.actor, { id: itemId })).moves).toEqual([]);

    const hidden = await createTestItem(member.actor, row.id, {
      restriction: { userIds: [member.user.id], groupIds: [] },
    });
    expect(await refusal(() => move(admin.actor, hidden.itemId, statusId(workflow, "Done")))).toBe("not_found");
    expect(
      await refusal(() =>
        transitionItem(db(), admin.actor, {
          itemId: randomUUID(),
          shownStatusId: statusId(workflow, "To do"),
          toStatusId: statusId(workflow, "Done"),
          resolutionId: null,
          requestKey: randomUUID(),
        }),
      ),
    ).toBe("not_found");
  });

  it("refuses a status from another project's workflow", async () => {
    const row = await project();
    const other = await workflowOf((await project()).key);
    const { itemId } = await createTestItem(member.actor, row.id);
    expect(await refusal(() => move(member.actor, itemId, statusId(other, "Done")))).toEqual({
      reason: "no-transition",
    });
  });
});

describe("drafts and publishing (D13)", () => {
  it("saves a draft only to the expected version, and discards it", async () => {
    const row = await project();
    const workflow = await workflowOf(row.key);
    const draft = { ...workflow.published, statuses: [...workflow.published.statuses] };
    const saved = await saveWorkflowDraft(db(), admin.actor, {
      projectId: row.id,
      expectedVersion: workflow.version,
      draft,
    });
    expect(saved.version).toBe(workflow.version + 1);
    await expect(
      saveWorkflowDraft(db(), admin.actor, { projectId: row.id, expectedVersion: workflow.version, draft }),
    ).rejects.toMatchObject({ code: "conflict" });
    await expect(
      saveWorkflowDraft(db(), admin.actor, { projectId: row.id, expectedVersion: saved.version, draft: { nope: 1 } }),
    ).rejects.toMatchObject({ code: "validation_failed" });
    expect((await workflowOf(row.key)).admin?.draft).toEqual(draft);
    // A member sees the published workflow, never the draft.
    expect((await getWorkflow(db(), member.actor, { projectKey: row.key })).admin).toBeNull();

    await discardWorkflowDraft(db(), admin.actor, { projectId: row.id, expectedVersion: saved.version });
    expect((await workflowOf(row.key)).admin?.draft).toBeNull();
  });

  it("refuses an invalid workflow, and statuses from elsewhere", async () => {
    const row = await project();
    const workflow = await workflowOf(row.key);
    const noDone = {
      ...workflow.published,
      statuses: workflow.published.statuses.map((s) => ({ ...s, category: s.category === "done" ? ("todo" as const) : s.category })),
    };
    await expect(publish(row.id, noDone)).rejects.toMatchObject({ code: "validation_failed" });
    const other = await workflowOf((await project()).key);
    const borrowed = { ...workflow.published, statuses: [...workflow.published.statuses, { ...other.published.statuses[0], name: "Borrowed" }] };
    borrowed.transitions = [...borrowed.transitions, { from: null, to: other.published.statuses[0].id, name: "", permission: null, requiredFields: [] }];
    await expect(publish(row.id, borrowed)).rejects.toMatchObject({ code: "validation_failed" });
    expect((await workflowOf(row.key)).publishedVersion).toBe(1);
  });

  it("publishes renames, swaps, new statuses and a new start as the next version, snapshot and audit (3.7, D16)", async () => {
    const row = await project();
    const workflow = await workflowOf(row.key);
    const [todo, doing, done] = workflow.published.statuses;
    const definition: WorkflowDefinition = {
      initial: "new-1",
      statuses: [
        { id: "new-1", name: "Triage", category: "todo" },
        { ...doing, name: "To do" },
        { ...todo, name: "In progress", category: "in_progress" },
        done,
      ],
      transitions: [
        { from: null, to: "new-1", name: "", permission: null, requiredFields: [] },
        { from: "new-1", to: doing.id, name: "Accept", permission: null, requiredFields: [] },
        { from: null, to: todo.id, name: "", permission: null, requiredFields: [] },
        { from: null, to: done.id, name: "", permission: null, requiredFields: [] },
      ],
    };
    const result = await publish(row.id, definition);
    expect(result).toEqual({ version: 2, jobId: null });

    const after = await workflowOf(row.key);
    expect(after.publishedVersion).toBe(2);
    expect(after.published.statuses.map((s) => [s.name, s.category])).toEqual([
      ["Triage", "todo"],
      ["To do", "in_progress"],
      ["In progress", "in_progress"],
      ["Done", "done"],
    ]);
    expect(after.published.statuses[1].id).toBe(doing.id);
    expect(after.published.initial).toBe(after.published.statuses[0].id);
    expect(after.admin?.versions.map((v) => v.version)).toEqual([2, 1]);

    const [snapshot] = await db()
      .select()
      .from(workflowVersions)
      .where(and(eq(workflowVersions.workflowId, after.workflowId), eq(workflowVersions.version, 2)));
    expect(snapshot.definition).toEqual(after.published);
    expect(snapshot.publishedByUserId).toBe(admin.user.id);

    const [audit] = await db()
      .select()
      .from(auditEvents)
      .where(and(eq(auditEvents.event, "workflows.published"), eq(auditEvents.targetId, row.id)));
    expect(audit.details).toEqual({
      version: 2,
      statusesAdded: 1,
      // Renamed, recategorized and moved; Done moved down one place.
      statusesChanged: 3,
      statusesRemoved: 0,
      transitionsAdded: 2,
      transitionsRemoved: 1,
      jobId: null,
    });
    expect(audit.sbuId).toBe(sbuId);
    expect(JSON.stringify(audit)).not.toMatch(/Triage|In progress|Accept/);

    // New items start in the new initial status.
    const { itemId } = await createTestItem(member.actor, row.id);
    expect((await getItem(db(), member.actor, { id: itemId })).status.name).toBe("Triage");
  });

  it("keeps version snapshots append-only for the runtime role", async () => {
    const row = await project();
    const workflow = await workflowOf(row.key);
    await expect(
      db().update(workflowVersions).set({ version: 9 }).where(eq(workflowVersions.workflowId, workflow.workflowId)),
    ).rejects.toThrow();
    await expect(
      db().delete(workflowVersions).where(eq(workflowVersions.workflowId, workflow.workflowId)),
    ).rejects.toThrow();
  });
});

describe("removing statuses that hold items (C1, D14)", () => {
  it("needs a target, keeps the removed row, moves the items in a job with history, and audits it", async () => {
    const row = await project();
    const workflow = await workflowOf(row.key);
    const [todo, doing, done] = workflow.published.statuses;
    const items = [];
    for (let i = 0; i < 3; i += 1) items.push((await createTestItem(member.actor, row.id)).itemId);
    await move(member.actor, items[0], doing.id);
    await move(member.actor, items[1], doing.id);
    const withoutDoing: WorkflowDefinition = {
      initial: todo.id,
      statuses: [todo, done],
      transitions: [
        { from: null, to: todo.id, name: "", permission: null, requiredFields: [] },
        { from: null, to: done.id, name: "", permission: null, requiredFields: [] },
      ],
    };
    await expect(publish(row.id, withoutDoing)).rejects.toMatchObject({ code: "validation_failed" });
    await expect(publish(row.id, withoutDoing, { [doing.id]: randomUUID() })).rejects.toMatchObject({
      code: "validation_failed",
    });

    const { jobId } = await publish(row.id, withoutDoing, { [doing.id]: done.id });
    expect(jobId).not.toBeNull();
    const [removed] = await db().select().from(workflowStatuses).where(eq(workflowStatuses.id, doing.id));
    expect(removed.removedAt).not.toBeNull();
    // Until the job runs, the item shows its removed status and can't move into it.
    const waiting = await getItem(db(), member.actor, { id: items[0] });
    expect(waiting.status).toMatchObject({ name: "In progress", removed: true });
    expect(waiting.moves.map((m) => m.name)).toEqual(["To do", "Done"]);
    expect((await workflowOf(row.key)).admin?.waiting).toEqual([{ id: doing.id, name: "In progress", items: 2 }]);
    // Publishing again waits for the move.
    await expect(publish(row.id, withoutDoing)).rejects.toMatchObject({ code: "conflict" });

    await runMoves();
    for (const itemId of items.slice(0, 2)) {
      expect(await currentStatus(itemId)).toMatchObject({ statusId: done.id, resolutionId: await resolutionId("Done") });
      // One change, so both rows share it; their order within it isn't fixed.
      const history = await listItemHistory(db(), member.actor, itemId);
      const change = history.filter((entry) => entry.changeId === history[0].changeId);
      expect(change).toHaveLength(2);
      expect(change).toContainEqual(
        expect.objectContaining({ field: "resolution", from: null, to: "Done", actorName: admin.user.name }),
      );
      expect(change).toContainEqual(expect.objectContaining({ field: "status-moved", from: "In progress", to: "Done" }));
    }
    expect((await currentStatus(items[2])).statusId).toBe(todo.id);
    const [job] = await db().select().from(backgroundJobs).where(eq(backgroundJobs.id, jobId!));
    expect(job).toMatchObject({ status: "succeeded", result: { moved: 2, resolutionsChanged: 2 }, totalCount: 2 });
    const [finished] = await db()
      .select()
      .from(auditEvents)
      .where(and(eq(auditEvents.event, "workflows.status-move-finished"), eq(auditEvents.targetId, row.id)));
    expect(finished.details).toEqual({ version: 2, moved: 2, resolutionsChanged: 2 });
    expect((await workflowOf(row.key)).admin?.waiting).toEqual([]);
  });

  it("sets and clears resolutions when a status changes category", async () => {
    const row = await project();
    const workflow = await workflowOf(row.key);
    const [todo, doing, done] = workflow.published.statuses;
    const intoDone = (await createTestItem(member.actor, row.id)).itemId;
    const outOfDone = (await createTestItem(member.actor, row.id)).itemId;
    await move(member.actor, intoDone, doing.id);
    await move(member.actor, outOfDone, done.id);
    const { jobId } = await publish(row.id, {
      ...workflow.published,
      statuses: [todo, { ...doing, category: "done" }, { ...done, category: "in_progress" }, { id: "new-1", name: "Closed", category: "done" }],
      transitions: [...workflow.published.transitions, { from: null, to: "new-1", name: "", permission: null, requiredFields: [] }],
    });
    expect(jobId).not.toBeNull();
    await runMoves();
    expect(await currentStatus(intoDone)).toMatchObject({ statusId: doing.id, resolutionId: await resolutionId("Done") });
    expect(await currentStatus(outOfDone)).toMatchObject({ statusId: done.id, resolutionId: null });
    const history = await listItemHistory(db(), member.actor, outOfDone);
    expect(history[0]).toMatchObject({ field: "resolution", from: "Done", to: null });
  });

  it("works in batches across a stop, and skips items someone moved meanwhile", async () => {
    const row = await project();
    const workflow = await workflowOf(row.key);
    const [todo, doing, done] = workflow.published.statuses;
    const total = STATUS_MOVE_BATCH + 5;
    // Inserted directly: making this many through the command would only slow the test.
    const [template] = await db().select().from(workItems).where(eq(workItems.id, (await createTestItem(member.actor, row.id)).itemId));
    const { id: _id, number: _number, ...base } = template;
    void _id;
    void _number;
    await db().insert(workItems).values(
      // Each needs its own rank, after the item it copies (Phase 7 D15).
      spacedRanks(total, "zz").map((rank, i) => ({ ...base, number: 1000 + i, statusId: doing.id, rank })),
    );
    const { jobId } = await publish(row.id, { ...workflow.published, statuses: [todo, done], transitions: workflow.published.transitions.filter((t) => t.to !== doing.id) }, { [doing.id]: todo.id });

    // One batch, as if the process then stopped.
    const claimed = await claimNextJob(db(), [STATUS_MOVE_JOB]);
    expect(claimed?.id).toBe(jobId);
    expect(await runBatch(db(), jobKinds, claimed!)).toBe("continue");
    const left = await db()
      .select({ id: workItems.id })
      .from(workItems)
      .where(and(eq(workItems.projectId, row.id), eq(workItems.statusId, doing.id)))
      .orderBy(asc(workItems.id));
    expect(left).toHaveLength(5);
    // Someone moves one of the rest first, through the command.
    await move(member.actor, left[0].id, done.id);
    // The lease lapses, and another runner picks it up.
    await db().update(backgroundJobs).set({ leaseExpiresAt: sql`now() - interval '1 second'` }).where(eq(backgroundJobs.id, jobId!));
    await runMoves();

    const [job] = await db().select().from(backgroundJobs).where(eq(backgroundJobs.id, jobId!));
    expect(job).toMatchObject({ status: "succeeded", result: { moved: total - 1, resolutionsChanged: 0 } });
    const counts = await db()
      .select({ statusId: workItems.statusId, n: sql<number>`count(*)::int` })
      .from(workItems)
      .where(eq(workItems.projectId, row.id))
      .groupBy(workItems.statusId);
    expect(Object.fromEntries(counts.map((c) => [c.statusId, c.n]))).toEqual({ [todo.id]: total, [done.id]: 1 });
  });

  it("can be started again after it failed", async () => {
    const row = await project();
    const workflow = await workflowOf(row.key);
    const [todo, doing, done] = workflow.published.statuses;
    const { itemId } = await createTestItem(member.actor, row.id);
    await move(member.actor, itemId, doing.id);
    const { jobId } = await publish(row.id, { ...workflow.published, statuses: [todo, done], transitions: workflow.published.transitions.filter((t) => t.to !== doing.id) }, { [doing.id]: todo.id });
    const fresh = await workflowOf(row.key);
    await expect(
      restartStatusMove(db(), admin.actor, { projectId: row.id, expectedVersion: fresh.version }),
    ).rejects.toMatchObject({ code: "conflict" });
    await db()
      .update(backgroundJobs)
      .set({ status: "failed", finishedAt: sql`now()`, leaseToken: null, leaseExpiresAt: null })
      .where(eq(backgroundJobs.id, jobId!));
    const failed = await workflowOf(row.key);
    expect(failed.admin?.job?.status).toBe("failed");
    await expect(
      restartStatusMove(db(), member.actor, { projectId: row.id, expectedVersion: failed.version }),
    ).rejects.toMatchObject({ code: "forbidden" });
    const { jobId: again } = await restartStatusMove(db(), admin.actor, { projectId: row.id, expectedVersion: failed.version });
    expect(again).not.toBe(jobId);
    await runMoves();
    expect((await currentStatus(itemId)).statusId).toBe(todo.id);
  });
});

describe("cleaning up old jobs (D14)", () => {
  it("deletes an old finished status move, and the workflow forgets it", async () => {
    const row = await project();
    const workflow = await workflowOf(row.key);
    const [todo, doing, done] = workflow.published.statuses;
    const { itemId } = await createTestItem(member.actor, row.id);
    await move(member.actor, itemId, doing.id);
    const { jobId } = await publish(
      row.id,
      { ...workflow.published, statuses: [todo, done], transitions: workflow.published.transitions.filter((t) => t.to !== doing.id) },
      { [doing.id]: todo.id },
    );
    await runMoves();
    await db()
      .update(backgroundJobs)
      .set({ finishedAt: sql`now() - interval '31 days'` })
      .where(eq(backgroundJobs.id, jobId!));
    await deleteOldFinishedJobs(db());
    expect(await db().select().from(backgroundJobs).where(eq(backgroundJobs.id, jobId!))).toEqual([]);
    const after = await workflowOf(row.key);
    expect(after.admin?.job).toBeNull();
    expect(after.admin?.waiting).toEqual([]);
  });
});

describe("only two places write an item's status (C1)", () => {
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      return statSync(path).isDirectory() ? files(path) : /\.tsx?$/.test(name) && !name.endsWith(".test.ts") ? [path] : [];
    });

  it("finds status changes only in the transition command and the status move job", () => {
    const writers = files("src").filter((path) => {
      const text = readFileSync(path, "utf8");
      return (
        /update\(workItems\)[\s\S]{0,200}?\.set\(\{[^}]*statusId/.test(text) ||
        /update\s+"?work_items"?[\s\S]{0,200}?set[\s\S]{0,200}?status_id/i.test(text)
      );
    });
    // Phase 18 (approved plan, Rules): a move's status mapping is a defined step inside the move command.
    expect(writers.map((path) => path.replaceAll("\\", "/")).sort()).toEqual([
      "src/modules/workflows/status-move-job.ts",
      "src/workflows/move-item.ts",
      "src/workflows/transition-item.ts",
    ]);
  });
});
