import { randomUUID } from "node:crypto";

import { and, asc, eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { getDatabase } from "@/db";
import {
  auditEvents,
  backgroundJobs,
  boards,
  projectRolePermissions,
  resolutions,
  workflows,
  workItemHistory,
  workItems,
} from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import { jobKinds } from "@/infrastructure/jobs/job-kinds";
import { claimNextJob, runBatch, runJobs } from "@/infrastructure/jobs/run-jobs";
import { withTransaction } from "@/infrastructure/transactions/with-transaction";
import { RANK_REBALANCE_BATCH, type BoardSettings } from "@/modules/boards/board-rules";
import { getBoard, getBoardSettings, saveBoardSettings } from "@/modules/boards/boards";
import { BoardChangedError, queueRebalance, rankOrder, REBALANCE_JOB } from "@/modules/boards/item-ranks";
import { compareRanks, MAX_RANK_LENGTH, spacedRanks } from "@/modules/boards/rank";
import type { Actor } from "@/modules/permissions/authorize";
import { updateItemField } from "@/modules/work-items/work-items";
import type { WorkflowDefinition } from "@/modules/workflows/workflow-rules";
import { getWorkflow, publishWorkflow } from "@/modules/workflows/workflows";
import { moveCard, type MoveCardInput } from "@/workflows/move-card";
import { TransitionRefusedError, type TransitionRefusal } from "@/workflows/transition-item";

import { actorFor, createUser } from "../../helpers/accounts";
import { createTestItem, paragraphDoc } from "../../helpers/items";
import { builtInTypeId, createProjectRow, createSbuRow, grantRole } from "../../helpers/projects";
import { runningSprint } from "../../helpers/sprints";

const db = () => getDatabase();

async function person() {
  const user = await createUser();
  return { user, actor: await actorFor(user) };
}

let admin: Awaited<ReturnType<typeof person>>;
let member: Awaited<ReturnType<typeof person>>;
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

const board = (actor: Actor, projectKey: string, filters: ("mine" | "recent")[] = [], cards = 100) =>
  getBoard(db(), actor, { projectKey, filters, cards });

async function itemRow(itemId: string) {
  const [row] = await db().select().from(workItems).where(eq(workItems.id, itemId));
  return row;
}

async function drop(
  actor: Actor,
  itemId: string,
  toStatusId: string | null,
  position: MoveCardInput["position"] = null,
  requestKey = randomUUID(),
) {
  const { statusId } = await itemRow(itemId);
  return moveCard(db(), actor, { itemId, shownStatusId: statusId, toStatusId, position, requestKey });
}

async function outcome(run: () => Promise<unknown>): Promise<TransitionRefusal | string> {
  try {
    await run();
    return "moved";
  } catch (error) {
    if (error instanceof BoardChangedError) return "board-changed";
    if (error instanceof TransitionRefusedError) return error.refusal;
    if (error instanceof AppError) return error.code;
    throw error;
  }
}

/** Card keys per column, left to right, as the reader sees them. */
async function layout(actor: Actor, projectKey: string, filters: ("mine" | "recent")[] = []) {
  const view = await board(actor, projectKey, filters);
  return Object.fromEntries(
    view.columns.map((column) => [
      column.name,
      view.cards.filter((card) => card.columnId === column.id).map((card) => card.key),
    ]),
  );
}

async function publish(projectId: string, projectKey: string, change: (d: WorkflowDefinition) => WorkflowDefinition) {
  const workflow = await getWorkflow(db(), admin.actor, { projectKey });
  const [row] = await db().select({ version: workflows.version }).from(workflows).where(eq(workflows.projectId, projectId));
  return publishWorkflow(db(), admin.actor, {
    projectId,
    expectedVersion: row.version,
    definition: change(workflow.published),
    moves: {},
  });
}

async function settingsOf(projectKey: string) {
  return getBoardSettings(db(), admin.actor, { projectKey });
}

async function save(projectId: string, version: number, settings: BoardSettings, actor = admin.actor) {
  return saveBoardSettings(db(), actor, { projectId, expectedVersion: version, settings });
}

describe("starter boards (D2, D3)", () => {
  it("gives Scrum and Kanban projects a column per status, and Basic projects none", async () => {
    const kanban = await project("kanban");
    const view = await board(member.actor, kanban.key);
    expect(view.board).toEqual({ kind: "kanban", hideDoneAfterDays: 14 });
    expect(view.columns.map((column) => column.name)).toEqual([
      "Backlog",
      "Selected",
      "In progress",
      "In review",
      "Done",
    ]);
    expect(view.columns.every((column) => column.statuses.length === 1 && column.limit === null)).toBe(true);

    const scrum = await project("scrum");
    expect((await board(member.actor, scrum.key)).board).toEqual({ kind: "scrum", hideDoneAfterDays: null });

    const basic = await project("basic");
    await expect(board(member.actor, basic.key)).rejects.toMatchObject({ code: "not_found" });
    await expect(settingsOf(basic.key)).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("cards (D8, D9, D15)", () => {
  it("shows items in rank order, new ones at the bottom, subtasks with their parent, and no epics", async () => {
    const row = await project();
    const first = await createTestItem(member.actor, row.id);
    const second = await createTestItem(member.actor, row.id, { dueDate: "2027-03-01", labels: ["ops"] });
    const sub = await createTestItem(member.actor, row.id, { parentId: first.itemId });
    await createTestItem(member.actor, row.id, { itemTypeId: await builtInTypeId("epic") });
    expect((await layout(member.actor, row.key)).Backlog).toEqual([first.key, second.key, sub.key]);
    const ranks = await Promise.all([first, second, sub].map(async (item) => (await itemRow(item.itemId)).rank));
    expect([...ranks].sort(compareRanks)).toEqual(ranks);

    const view = await board(member.actor, row.key);
    const card = view.cards.find((c) => c.id === second.itemId)!;
    expect(card).toMatchObject({ dueDate: "2027-03-01", hasLabels: true, hasDescription: false, parentKey: null });
    expect(view.cards.find((c) => c.id === sub.itemId)!.parentKey).toBe(first.key);
  });
});

describe("dropping a card (D10 to D12)", () => {
  it("moves it to the column's status and next to a card, with history, the status time and one event", async () => {
    const row = await project();
    const view = await board(member.actor, row.key);
    const [backlog, , doing] = view.columns;
    const a = await createTestItem(member.actor, row.id);
    const b = await createTestItem(member.actor, row.id);
    const c = await createTestItem(member.actor, row.id);
    await drop(member.actor, a.itemId, doing.statuses[0].id);
    const before = await itemRow(c.itemId);
    await new Promise((resolve) => setTimeout(resolve, 20));
    await drop(member.actor, c.itemId, doing.statuses[0].id, { beforeItemId: a.itemId });
    expect(await layout(member.actor, row.key)).toMatchObject({ Backlog: [b.key], "In progress": [c.key, a.key] });

    const after = await itemRow(c.itemId);
    expect(after.statusId).toBe(doing.statuses[0].id);
    expect(after.statusChangedAt.getTime()).toBeGreaterThan(before.statusChangedAt.getTime());
    const history = await db().select().from(workItemHistory).where(eq(workItemHistory.itemId, c.itemId));
    expect(history.map((h) => h.field).sort()).toEqual(["created", "status"]);

    // Within a column, by rank only: no history, no status time.
    await drop(member.actor, a.itemId, null, { beforeItemId: c.itemId });
    expect((await layout(member.actor, row.key))["In progress"]).toEqual([a.key, c.key]);
    expect((await itemRow(a.itemId)).statusId).toBe(doing.statuses[0].id);
    expect(await db().select().from(workItemHistory).where(eq(workItemHistory.itemId, a.itemId))).toHaveLength(2);
    void backlog;
  });

  it("gives Done the default resolution", async () => {
    const row = await project();
    const view = await board(member.actor, row.key);
    const done = view.columns.at(-1)!;
    const item = await createTestItem(member.actor, row.id);
    await drop(member.actor, item.itemId, done.statuses[0].id);
    const [defaultResolution] = await db().select().from(resolutions).where(eq(resolutions.name, "Done"));
    expect((await itemRow(item.itemId)).resolutionId).toBe(defaultResolution.id);
  });

  it("refuses what the workflow refuses, and changes nothing, rank included", async () => {
    const row = await project();
    const view = await board(member.actor, row.key);
    const [backlog, selected, doing, review] = view.columns.map((column) => column.statuses[0].id);
    // Only a direct move from Backlog to Selected, and In review needs a due date.
    await publish(row.id, row.key, (d) => ({
      ...d,
      transitions: [
        { from: backlog, to: selected, name: "", permission: null, requiredFields: [] },
        { from: null, to: backlog, name: "", permission: null, requiredFields: [] },
        { from: null, to: doing, name: "", permission: "project.administer", requiredFields: [] },
        { from: null, to: review, name: "", permission: null, requiredFields: ["dueDate"] },
        ...d.transitions.filter((t) => t.to !== selected && t.to !== backlog && t.to !== doing && t.to !== review),
      ],
    }));
    const a = await createTestItem(member.actor, row.id);
    const b = await createTestItem(member.actor, row.id);
    const rank = (await itemRow(b.itemId)).rank;
    await drop(member.actor, a.itemId, selected);
    expect(await outcome(() => drop(member.actor, b.itemId, review, { beforeItemId: a.itemId }))).toEqual({
      reason: "fields",
      fields: ["dueDate"],
    });
    expect(await outcome(() => drop(member.actor, b.itemId, doing))).toEqual({
      reason: "permission",
      permission: "project.administer",
    });
    expect(await outcome(() => drop(member.actor, a.itemId, backlog))).toBe("moved");
    await drop(member.actor, a.itemId, selected);
    expect(await outcome(() => drop(member.actor, a.itemId, randomUUID()))).toEqual({ reason: "no-transition" });
    expect(await itemRow(b.itemId)).toMatchObject({ statusId: backlog, rank });
    // A board that showed another status moves nothing.
    expect(
      await outcome(() =>
        moveCard(db(), member.actor, {
          itemId: b.itemId,
          shownStatusId: selected,
          toStatusId: backlog,
          position: null,
          requestKey: randomUUID(),
        }),
      ),
    ).toEqual({ reason: "stale", currentStatusId: backlog });
    expect(
      await outcome(() =>
        moveCard(db(), member.actor, {
          itemId: b.itemId,
          shownStatusId: selected,
          toStatusId: null,
          position: { afterItemId: a.itemId },
          requestKey: randomUUID(),
        }),
      ),
    ).toEqual({ reason: "stale", currentStatusId: backlog });
  });

  it("moves once for a repeated key, and refuses viewers, hidden and missing items", async () => {
    const row = await project();
    const view = await board(member.actor, row.key);
    const doing = view.columns[2].statuses[0].id;
    const item = await createTestItem(member.actor, row.id);
    const key = randomUUID();
    const { statusId } = await itemRow(item.itemId);
    const input = { itemId: item.itemId, shownStatusId: statusId, toStatusId: doing, position: null, requestKey: key };
    await Promise.all([moveCard(db(), member.actor, input), moveCard(db(), member.actor, input)]);
    const history = await db().select().from(workItemHistory).where(eq(workItemHistory.itemId, item.itemId));
    expect(history.filter((h) => h.field === "status")).toHaveLength(1);

    expect(await outcome(() => drop(viewer.actor, item.itemId, view.columns[0].statuses[0].id))).toBe("forbidden");
    expect(await outcome(() => drop(viewer.actor, item.itemId, null, { beforeItemId: item.itemId }))).toBe("forbidden");
    const hidden = await createTestItem(member.actor, row.id, {
      restriction: { userIds: [member.user.id], groupIds: [] },
    });
    expect(await outcome(() => drop(other.actor, hidden.itemId, doing))).toBe("not_found");
    expect(
      await outcome(() =>
        moveCard(db(), other.actor, {
          itemId: randomUUID(),
          shownStatusId: randomUUID(),
          toStatusId: doing,
          position: null,
          requestKey: randomUUID(),
        }),
      ),
    ).toBe("not_found");
  });

  it("refuses a place next to a card the person can't see, or the card itself", async () => {
    const row = await project();
    const item = await createTestItem(member.actor, row.id);
    const hidden = await createTestItem(member.actor, row.id, {
      restriction: { userIds: [member.user.id], groupIds: [] },
    });
    expect(await outcome(() => drop(other.actor, item.itemId, null, { afterItemId: hidden.itemId }))).toBe(
      "board-changed",
    );
    expect(await outcome(() => drop(other.actor, item.itemId, null, { afterItemId: item.itemId }))).toBe(
      "board-changed",
    );
    expect(await outcome(() => drop(other.actor, item.itemId, null, { afterItemId: randomUUID() }))).toBe(
      "board-changed",
    );
  });

  it("places a card between visible neighbours without taking a hidden item's key", async () => {
    const row = await project();
    const a = await createTestItem(member.actor, row.id);
    const hidden = await createTestItem(member.actor, row.id, {
      restriction: { userIds: [member.user.id], groupIds: [] },
    });
    const b = await createTestItem(member.actor, row.id);
    const c = await createTestItem(member.actor, row.id);
    await drop(other.actor, c.itemId, null, { afterItemId: a.itemId });
    expect((await layout(other.actor, row.key)).Backlog).toEqual([a.key, c.key, b.key]);
    const order = await db()
      .select({ id: workItems.id })
      .from(workItems)
      .where(eq(workItems.projectId, row.id))
      .orderBy(asc(rankOrder));
    expect(order.map((o) => o.id)).toEqual([a.itemId, c.itemId, hidden.itemId, b.itemId]);
  });

  it("without edit permission, changes status and keeps the card's place", async () => {
    const row = await project();
    await db()
      .delete(projectRolePermissions)
      .where(and(eq(projectRolePermissions.projectId, row.id), eq(projectRolePermissions.permission, "items.edit")));
    const view = await board(member.actor, row.key);
    const a = await createTestItem(member.actor, row.id);
    const b = await createTestItem(member.actor, row.id);
    const rank = (await itemRow(b.itemId)).rank;
    await drop(member.actor, b.itemId, view.columns[1].statuses[0].id, { beforeItemId: a.itemId });
    expect(await itemRow(b.itemId)).toMatchObject({ statusId: view.columns[1].statuses[0].id, rank });
    expect(await outcome(() => drop(member.actor, b.itemId, null, { beforeItemId: a.itemId }))).toBe("forbidden");
  });

  it("refuses one of two drops into the same gap at once, or places both, and never fails otherwise", async () => {
    const row = await project();
    const anchor = await createTestItem(member.actor, row.id);
    const results: string[] = [];
    for (let round = 0; round < 5; round += 1) {
      const x = await createTestItem(member.actor, row.id);
      const y = await createTestItem(member.actor, row.id);
      const [one, two] = await Promise.all([
        outcome(() => drop(member.actor, x.itemId, null, { afterItemId: anchor.itemId })),
        outcome(() => drop(other.actor, y.itemId, null, { afterItemId: anchor.itemId })),
      ]);
      results.push(one as string, two as string);
    }
    expect(results.every((r) => r === "moved" || r === "board-changed")).toBe(true);
    const ranks = await db().select({ rank: workItems.rank }).from(workItems).where(eq(workItems.projectId, row.id));
    expect(new Set(ranks.map((r) => r.rank)).size).toBe(ranks.length);
  });
});

describe("what a board shows (D17, D18)", () => {
  it("leaves out hidden items from cards and counts, and filters by mine and recent", async () => {
    const row = await project();
    const mine = await createTestItem(member.actor, row.id, { assigneeUserId: member.user.id });
    const theirs = await createTestItem(member.actor, row.id);
    const hidden = await createTestItem(member.actor, row.id, {
      restriction: { userIds: [member.user.id], groupIds: [] },
    });
    const forOther = await board(other.actor, row.key);
    expect(forOther.cards.map((c) => c.id).sort()).toEqual([mine.itemId, theirs.itemId].sort());
    expect(forOther.columns[0].count).toBe(2);
    expect((await board(member.actor, row.key)).columns[0].count).toBe(3);

    const filtered = await board(member.actor, row.key, ["mine"]);
    expect(filtered.cards.map((c) => c.id)).toEqual([mine.itemId]);
    // Counts and limits are before quick filters; the matching number is after.
    expect(filtered.columns[0]).toMatchObject({ count: 3, matching: 1 });

    await db().update(workItems).set({ updatedAt: sql`now() - interval '2 days'` }).where(eq(workItems.id, theirs.itemId));
    expect((await board(member.actor, row.key, ["recent"])).cards.map((c) => c.id).sort()).toEqual(
      [mine.itemId, hidden.itemId].sort(),
    );
  });

  it("hides Done items past the cutoff on Kanban boards only", async () => {
    for (const template of ["kanban", "scrum"] as const) {
      const row = await project(template);
      const done = (await board(member.actor, row.key)).columns.at(-1)!;
      const recent = await createTestItem(member.actor, row.id);
      const old = await createTestItem(member.actor, row.id);
      // A Scrum board shows the running sprint (Phase 8 D16).
      if (template === "scrum") await runningSprint(admin.actor, row.id, [recent.itemId, old.itemId]);
      await drop(member.actor, recent.itemId, done.statuses[0].id);
      await drop(member.actor, old.itemId, done.statuses[0].id);
      await db()
        .update(workItems)
        .set({ statusChangedAt: sql`now() - interval '15 days'` })
        .where(eq(workItems.id, old.itemId));
      const shown = (await layout(member.actor, row.key)).Done;
      expect(shown).toEqual(template === "kanban" ? [recent.key] : [recent.key, old.key]);
    }
  });

  it("shows the first cards of each column, with how many match", async () => {
    const row = await project();
    const template = await itemRow((await createTestItem(member.actor, row.id)).itemId);
    const { id: _id, number: _number, rank: _rank, ...base } = template;
    void [_id, _number, _rank];
    await db()
      .insert(workItems)
      .values(spacedRanks(104, "z").map((rank, i) => ({ ...base, number: 100 + i, rank })));
    const first = await board(member.actor, row.key);
    expect(first.columns[0]).toMatchObject({ count: 105, matching: 105 });
    expect(first.cards).toHaveLength(100);
    expect((await board(member.actor, row.key, [], 200)).cards).toHaveLength(105);
  });
});

describe("board settings (D5 to D7)", () => {
  it("merges statuses, leaves one off, sets limits and the cutoff, audits counts and refuses stale saves", async () => {
    const row = await project();
    const settings = await settingsOf(row.key);
    const [backlog, selected, doing, review, done] = settings.columns;
    const item = await createTestItem(member.actor, row.id);
    const next: BoardSettings = {
      columns: [
        { id: selected.id, name: "Ready", limit: 3, statusIds: [...selected.statusIds] },
        { id: "new-1", name: "Working", limit: 2, statusIds: [...doing.statusIds, ...review.statusIds] },
        { id: done.id, name: done.name, limit: null, statusIds: done.statusIds },
      ],
      hideDoneAfterDays: 30,
    };
    const { version } = await save(row.id, settings.board.version, next);
    expect(version).toBe(settings.board.version + 1);
    await expect(save(row.id, settings.board.version, next)).rejects.toMatchObject({ code: "conflict" });

    const view = await board(member.actor, row.key);
    expect(view.columns.map((c) => [c.name, c.limit, c.statuses.map((s) => s.name)])).toEqual([
      ["Ready", 3, ["Selected"]],
      ["Working", 2, ["In progress", "In review"]],
      ["Done", null, ["Done"]],
    ]);
    expect(view.board.hideDoneAfterDays).toBe(30);
    // Backlog is off the board now, with its item.
    expect(view.offBoard).toBe(1);
    expect(view.cards.map((c) => c.id)).not.toContain(item.itemId);
    expect((await settingsOf(row.key)).offBoardItems).toBe(1);
    void backlog;

    const [audit] = await db()
      .select()
      .from(auditEvents)
      .where(and(eq(auditEvents.event, "boards.updated"), eq(auditEvents.targetId, row.id)));
    expect(audit.details).toEqual({
      columnsAdded: 1,
      columnsRemoved: 3,
      columnsKept: 2,
      statusesOffBoard: 1,
      backlogEnabled: false,
    });
    expect(JSON.stringify(audit)).not.toMatch(/Working|Ready/);
  });

  it("swaps two column names and refuses invalid settings", async () => {
    const row = await project();
    const settings = await settingsOf(row.key);
    const swapped = settings.columns.map((c, i) => ({
      ...c,
      name: i === 0 ? settings.columns[1].name : i === 1 ? settings.columns[0].name : c.name,
    }));
    const { version } = await save(row.id, settings.board.version, { columns: swapped, hideDoneAfterDays: 14 });
    expect((await board(member.actor, row.key)).columns.slice(0, 2).map((c) => c.name)).toEqual(["Selected", "Backlog"]);

    const other = await project();
    const foreign = (await settingsOf(other.key)).columns[0].statusIds;
    const bad: BoardSettings[] = [
      { columns: [], hideDoneAfterDays: null },
      { columns: [{ id: "a", name: " ", limit: null, statusIds: [] }], hideDoneAfterDays: null },
      { columns: [{ id: "a", name: "A", limit: 0, statusIds: [] }], hideDoneAfterDays: null },
      { columns: [{ id: "a", name: "A", limit: null, statusIds: foreign }], hideDoneAfterDays: null },
      {
        columns: [
          { id: "a", name: "A", limit: null, statusIds: swapped[0].statusIds },
          { id: "b", name: "a", limit: null, statusIds: [] },
        ],
        hideDoneAfterDays: null,
      },
      {
        columns: [
          { id: "a", name: "A", limit: null, statusIds: swapped[0].statusIds },
          { id: "b", name: "B", limit: null, statusIds: swapped[0].statusIds },
        ],
        hideDoneAfterDays: null,
      },
      { columns: [{ id: "a", name: "A", limit: null, statusIds: [] }], hideDoneAfterDays: 0 },
    ];
    for (const settings of bad) {
      await expect(save(row.id, version, settings)).rejects.toMatchObject({ code: "validation_failed" });
    }
    const scrum = await project("scrum");
    const scrumSettings = await settingsOf(scrum.key);
    for (const settings of [
      { columns: [{ ...scrumSettings.columns[0], limit: 3 }], hideDoneAfterDays: null },
      { columns: scrumSettings.columns, hideDoneAfterDays: 14 },
    ]) {
      await expect(save(scrum.id, scrumSettings.board.version, settings)).rejects.toMatchObject({
        code: "validation_failed",
      });
    }
    await expect(save(row.id, version, { columns: swapped, hideDoneAfterDays: 14 }, member.actor)).rejects.toMatchObject({
      code: "forbidden",
    });
  });
});

describe("publishing a workflow updates the board (D4)", () => {
  it("adds a column for a new status after its category, and drops a removed one", async () => {
    const row = await project();
    await publish(row.id, row.key, (d) => {
      const review = d.statuses.find((s) => s.name === "In review")!;
      const extra = { id: "new-1", name: "Testing", category: "in_progress" as const };
      return {
        ...d,
        statuses: [...d.statuses.filter((s) => s.id !== review.id), extra],
        transitions: [
          ...d.transitions.filter((t) => t.to !== review.id),
          { from: null, to: "new-1", name: "", permission: null, requiredFields: [] },
        ],
      };
    });
    const view = await board(member.actor, row.key);
    expect(view.columns.map((c) => [c.name, c.statuses.map((s) => s.name)])).toEqual([
      ["Backlog", ["Backlog"]],
      ["Selected", ["Selected"]],
      ["In progress", ["In progress"]],
      // After the last column that still holds an In progress status.
      ["Testing", ["Testing"]],
      ["In review", []],
      ["Done", ["Done"]],
    ]);
  });
});

describe("rebalancing ranks (D16)", () => {
  it("queues one rebalance when a key grows long", async () => {
    const row = await project();
    const a = await createTestItem(member.actor, row.id);
    const b = await createTestItem(member.actor, row.id);
    const c = await createTestItem(member.actor, row.id);
    const ranks = [(await itemRow(a.itemId)).rank, (await itemRow(b.itemId)).rank];
    // B's key just below a long one, so the next drop between them is longer than the limit.
    await db().update(workItems).set({ rank: `${ranks[0]}${"0".repeat(MAX_RANK_LENGTH)}1` }).where(eq(workItems.id, b.itemId));
    await drop(member.actor, c.itemId, null, { beforeItemId: b.itemId });
    expect((await itemRow(c.itemId)).rank.length).toBeGreaterThan(MAX_RANK_LENGTH);
    const jobs = () =>
      db()
        .select()
        .from(backgroundJobs)
        .where(and(eq(backgroundJobs.kind, REBALANCE_JOB), sql`${backgroundJobs.input} ->> 'projectId' = ${row.id}`));
    expect(await jobs()).toHaveLength(1);
    await drop(member.actor, c.itemId, null, { beforeItemId: b.itemId });
    expect(await jobs()).toHaveLength(1);
    await runJobs(db(), jobKinds, { kinds: [REBALANCE_JOB], limit: 5 });
    expect((await jobs())[0]).toMatchObject({ status: "succeeded", result: { rewritten: 3 } });
    expect((await layout(member.actor, row.key)).Backlog).toEqual([a.key, c.key, b.key]);
    const after = await Promise.all([a, b, c].map(async (item) => (await itemRow(item.itemId)).rank));
    expect(Math.max(...after.map((rank) => rank.length))).toBeLessThan(8);
  });

  it("keeps the order in batches across a stop, while cards move and are created", async () => {
    const row = await project();
    const template = await itemRow((await createTestItem(member.actor, row.id)).itemId);
    const { id: _id, number: _number, rank: _rank, ...base } = template;
    void [_id, _number, _rank];
    const total = RANK_REBALANCE_BATCH + 20;
    await db()
      .insert(workItems)
      .values(spacedRanks(total, "V").map((rank, i) => ({ ...base, number: 1000 + i, rank })));
    const order = async () =>
      (
        await db()
          .select({ id: workItems.id })
          .from(workItems)
          .where(eq(workItems.projectId, row.id))
          .orderBy(asc(rankOrder))
      ).map((o) => o.id);
    const start = await order();

    await withTransaction(db(), (tx) => queueRebalance(tx, { projectId: row.id, organizationId: template.organizationId }));
    const claimed = await claimNextJob(db(), [REBALANCE_JOB]);
    expect(await runBatch(db(), jobKinds, claimed!)).toBe("continue");
    expect(await order()).toEqual(start);

    // Between batches, a card near the top moves and a new one arrives at the bottom.
    await drop(member.actor, start[3], null, { beforeItemId: start[1] });
    const created = await createTestItem(member.actor, row.id);
    const expected = [start[0], start[3], start[1], start[2], ...start.slice(4), created.itemId];
    expect(await order()).toEqual(expected);

    await db().update(backgroundJobs).set({ leaseExpiresAt: sql`now() - interval '1 second'` }).where(eq(backgroundJobs.id, claimed!.id));
    await runJobs(db(), jobKinds, { kinds: [REBALANCE_JOB], limit: 5 });
    const [job] = await db().select().from(backgroundJobs).where(eq(backgroundJobs.id, claimed!.id));
    expect(job.status).toBe("succeeded");
    expect(await order()).toEqual(expected);
    const ranks = await db().select({ rank: workItems.rank }).from(workItems).where(eq(workItems.projectId, row.id));
    expect(Math.max(...ranks.map((r) => r.rank.length))).toBeLessThan(8);
  });
});

describe("history and status time stay right", () => {
  it("doesn't change the status time for other edits", async () => {
    const row = await project();
    const item = await createTestItem(member.actor, row.id);
    const before = await itemRow(item.itemId);
    await updateItemField(db(), member.actor, {
      itemId: item.itemId,
      field: "description",
      shown: null,
      value: paragraphDoc("Steps"),
    });
    expect((await itemRow(item.itemId)).statusChangedAt).toEqual(before.statusChangedAt);
    expect(await db().select().from(boards).where(eq(boards.projectId, row.id))).toHaveLength(1);
  });
});
