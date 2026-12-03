import { randomUUID } from "node:crypto";

import { and, asc, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { getDatabase } from "@/db";
import { auditEvents, boards, sprints, workItemHistory, workItems } from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import { getBoard, getBoardCard, getBoardSettings, saveBoardSettings } from "@/modules/boards/boards";
import type { Actor } from "@/modules/permissions/authorize";
import { MAX_PLANNED_SPRINTS, MAX_SPRINT_ITEMS } from "@/modules/sprints/sprint-rules";
import {
  createSprint,
  deleteSprint,
  getBacklog,
  getBacklogRow,
  moveSprint,
  SprintRefusedError,
  startSprint,
  updateSprint,
} from "@/modules/sprints/sprints";
import { getItem, listItemHistory, updateItemField } from "@/modules/work-items/work-items";
import { completeSprint, type CompletionTarget } from "@/workflows/complete-sprint";
import { moveCard } from "@/workflows/move-card";
import { planItems } from "@/workflows/plan-items";

import { actorFor, createUser } from "../../helpers/accounts";
import { createTestItem } from "../../helpers/items";
import { builtInTypeId, createProjectRow, createSbuRow, grantRole } from "../../helpers/projects";
import { planInto, runningSprint, sprintVersion, startTestSprint } from "../../helpers/sprints";

const db = () => getDatabase();
const view = { filters: [] as ("mine" | "recent")[], text: "", rows: 100 };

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

async function project(template: "scrum" | "kanban" | "basic" = "scrum") {
  const row = await createProjectRow(sbuId, admin.user, template);
  await grantRole(row.id, { type: "sbu", id: sbuId }, "member");
  await grantRole(row.id, { type: "user", id: viewer.user.id }, "viewer");
  return row;
}

async function refusal(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
    return "done";
  } catch (error) {
    if (error instanceof SprintRefusedError) return error.reason;
    if (error instanceof AppError) return error.code;
    throw error;
  }
}

const backlog = (actor: Actor, projectKey: string, filters: ("mine" | "recent")[] = [], text = "") =>
  getBacklog(db(), actor, { projectKey, view: { filters, text, rows: 100 } });

/** Row keys per section, as the reader sees the backlog: sprints in order, then "backlog". */
async function sections(actor: Actor, projectKey: string) {
  const data = await backlog(actor, projectKey);
  const keysIn = (section: string) => data.rows.filter((row) => row.section === section).map((row) => row.key);
  return [
    ...data.sprints.map((sprint) => [sprint.name, keysIn(sprint.id)] as const),
    ["backlog", keysIn("backlog")] as const,
  ];
}

async function sprintRow(sprintId: string) {
  const [row] = await db().select().from(sprints).where(eq(sprints.id, sprintId));
  return row;
}

async function sprintOf(itemId: string) {
  const [row] = await db().select({ sprintId: workItems.sprintId }).from(workItems).where(eq(workItems.id, itemId));
  return row.sprintId;
}

async function finish(itemId: string, projectKey: string) {
  const done = (await getBoard(db(), admin.actor, { projectKey, filters: [], cards: 100 })).columns.at(-1)!;
  const [row] = await db().select({ statusId: workItems.statusId }).from(workItems).where(eq(workItems.id, itemId));
  await moveCard(db(), member.actor, {
    itemId,
    shownStatusId: row.statusId,
    toStatusId: done.statuses[0].id,
    position: null,
    requestKey: randomUUID(),
  });
}

async function complete(sprintId: string, destination: CompletionTarget, requestKey = randomUUID()) {
  return completeSprint(db(), admin.actor, {
    sprintId,
    expectedVersion: await sprintVersion(sprintId),
    destination,
    requestKey,
  });
}

describe("making sprints (5.2, D3, D7)", () => {
  it("names new sprints after the project, and only sprint managers make them", async () => {
    const row = await project();
    const first = await createSprint(db(), admin.actor, { projectId: row.id, name: null });
    const second = await createSprint(db(), admin.actor, { projectId: row.id, name: "  Polish  " });
    expect((await sprintRow(first.sprintId)).name).toBe(`${row.key} Sprint 1`);
    expect((await sprintRow(second.sprintId)).name).toBe("Polish");
    expect((await backlog(member.actor, row.key)).sprints.map((sprint) => [sprint.name, sprint.state])).toEqual([
      [`${row.key} Sprint 1`, "planned"],
      ["Polish", "planned"],
    ]);

    expect(await refusal(() => createSprint(db(), member.actor, { projectId: row.id, name: null }))).toBe("forbidden");
    expect(await refusal(() => createSprint(db(), admin.actor, { projectId: row.id, name: "x".repeat(81) }))).toBe(
      "validation_failed",
    );
    const kanban = await project("kanban");
    expect(await refusal(() => createSprint(db(), admin.actor, { projectId: kanban.id, name: null }))).toBe(
      "not_found",
    );
  });

  it(`refuses a planned sprint past ${MAX_PLANNED_SPRINTS}`, async () => {
    const row = await project();
    for (let i = 0; i < MAX_PLANNED_SPRINTS; i += 1) {
      await createSprint(db(), admin.actor, { projectId: row.id, name: null });
    }
    expect(await refusal(() => createSprint(db(), admin.actor, { projectId: row.id, name: null }))).toBe(
      "planned-limit",
    );
  });

  it("edits, reorders and refuses stale versions and bad dates", async () => {
    const row = await project();
    const a = (await createSprint(db(), admin.actor, { projectId: row.id, name: "A" })).sprintId;
    const b = (await createSprint(db(), admin.actor, { projectId: row.id, name: "B" })).sprintId;
    const details = { name: "Alpha", goal: "Sign-in works.", startDate: "2026-12-07", endDate: "2026-12-18" };
    const before = await sprintVersion(a);
    await updateSprint(db(), admin.actor, { sprintId: a, expectedVersion: before, details });
    expect(await sprintRow(a)).toMatchObject({ ...details, version: before + 1 });
    expect(
      await refusal(() => updateSprint(db(), admin.actor, { sprintId: a, expectedVersion: before, details })),
    ).toBe("conflict");
    for (const dates of [
      { startDate: "2026-12-07", endDate: null },
      { startDate: "2026-12-07", endDate: "2026-12-06" },
      { startDate: "2026-12-07", endDate: "2027-12-08" },
    ]) {
      expect(
        await refusal(() =>
          updateSprint(db(), admin.actor, {
            sprintId: a,
            expectedVersion: before + 1,
            details: { ...details, ...dates },
          }),
        ),
      ).toBe("validation_failed");
    }

    await moveSprint(db(), admin.actor, { sprintId: b, expectedVersion: await sprintVersion(b), direction: "up" });
    expect((await backlog(member.actor, row.key)).sprints.map((sprint) => sprint.name)).toEqual(["B", "Alpha"]);
    // Already first: nothing changes.
    await moveSprint(db(), admin.actor, { sprintId: b, expectedVersion: await sprintVersion(b), direction: "up" });
    expect((await backlog(member.actor, row.key)).sprints.map((sprint) => sprint.name)).toEqual(["B", "Alpha"]);
    expect(
      await refusal(() => moveSprint(db(), admin.actor, { sprintId: a, expectedVersion: 99, direction: "up" })),
    ).toBe("conflict");
  });

  it("deletes a planned sprint, sending its items to the backlog with history", async () => {
    const row = await project();
    const sprintId = (await createSprint(db(), admin.actor, { projectId: row.id, name: "Doomed" })).sprintId;
    const one = await createTestItem(member.actor, row.id);
    const two = await createTestItem(member.actor, row.id, { restriction: { userIds: [member.user.id], groupIds: [] } });
    await planInto(member.actor, sprintId, [one.itemId, two.itemId]);

    await deleteSprint(db(), admin.actor, { sprintId, expectedVersion: await sprintVersion(sprintId) });
    expect((await sprintRow(sprintId)).deletedAt).not.toBeNull();
    expect(await sprintOf(one.itemId)).toBeNull();
    // A hidden item goes too (C2).
    expect(await sprintOf(two.itemId)).toBeNull();
    expect((await backlog(admin.actor, row.key)).sprints).toEqual([]);
    const history = await listItemHistory(db(), member.actor, one.itemId);
    // Newest first.
    expect(history.filter((entry) => entry.field === "sprint").map((entry) => [entry.from, entry.to])).toEqual([
      ["Doomed", null],
      [null, "Doomed"],
    ]);
    const [audit] = await db()
      .select()
      .from(auditEvents)
      .where(and(eq(auditEvents.event, "sprints.deleted"), eq(auditEvents.targetId, sprintId)));
    expect(audit.details).toEqual({ itemsMoved: 2 });
    expect(JSON.stringify(audit)).not.toContain("Doomed");
    expect(await refusal(() => deleteSprint(db(), admin.actor, { sprintId, expectedVersion: 1 }))).toBe("not_found");
  });
});

describe("starting a sprint (5.3, D5)", () => {
  it("needs both dates, allows one active sprint, and starts once per request key", async () => {
    const row = await project();
    const a = (await createSprint(db(), admin.actor, { projectId: row.id, name: "A" })).sprintId;
    const b = (await createSprint(db(), admin.actor, { projectId: row.id, name: "B" })).sprintId;
    const start = async (
      sprintId: string,
      requestKey = randomUUID(),
      dates: { startDate: string | null; endDate: string | null } = { startDate: "2026-12-07", endDate: "2026-12-20" },
    ) =>
      startSprint(db(), admin.actor, {
        sprintId,
        expectedVersion: (await sprintRow(sprintId)).state === "planned" ? await sprintVersion(sprintId) : 1,
        details: { name: "A", goal: "Ship it", ...dates },
        requestKey,
      });

    expect(await refusal(() => start(a, randomUUID(), { startDate: null, endDate: null }))).toBe(
      "validation_failed",
    );
    expect(await refusal(() => start(b, randomUUID()))).toBe("done");
    expect(await refusal(() => start(a))).toBe("active-exists");
    // The same request again gives the same answer, without starting twice.
    const key = randomUUID();
    const other = await project();
    const c = (await createSprint(db(), admin.actor, { projectId: other.id, name: "C" })).sprintId;
    const first = await start(c, key);
    expect(await start(c, key)).toEqual(first);
    const audits = await db()
      .select()
      .from(auditEvents)
      .where(and(eq(auditEvents.event, "sprints.started"), eq(auditEvents.targetId, c)));
    expect(audits).toHaveLength(1);
    expect(audits[0].details).toEqual({});
    expect(await sprintRow(c)).toMatchObject({ state: "active", goal: "Ship it", startDate: "2026-12-07" });
    expect((await sprintRow(c)).startedAt).not.toBeNull();
    expect(await refusal(() => start(c))).toBe("not-plannable");
    expect(await refusal(() => startTestSprint(member.actor, a))).toBe("forbidden");
  });
});

describe("planning (5.1, D2, D4, D10)", () => {
  it("moves items between sections and ranks them, in the order given", async () => {
    const row = await project();
    const sprintId = (await createSprint(db(), admin.actor, { projectId: row.id, name: "S" })).sprintId;
    const [one, two, three] = [
      await createTestItem(member.actor, row.id),
      await createTestItem(member.actor, row.id),
      await createTestItem(member.actor, row.id),
    ];
    expect(await sections(member.actor, row.key)).toEqual([
      ["S", []],
      ["backlog", [one.key, two.key, three.key]],
    ]);
    await planItems(db(), member.actor, {
      itemIds: [three.itemId, one.itemId],
      sprintId,
      position: null,
      requestKey: randomUUID(),
    });
    expect(await sections(member.actor, row.key)).toEqual([
      ["S", [one.key, three.key]],
      ["backlog", [two.key]],
    ]);
    await planItems(db(), member.actor, {
      itemIds: [three.itemId, one.itemId],
      sprintId,
      position: { beforeItemId: one.itemId },
      requestKey: randomUUID(),
    });
    expect((await sections(member.actor, row.key))[0]).toEqual(["S", [three.key, one.key]]);
    await planItems(db(), member.actor, {
      itemIds: [one.itemId],
      sprintId: null,
      position: { afterItemId: two.itemId },
      requestKey: randomUUID(),
    });
    expect(await sections(member.actor, row.key)).toEqual([
      ["S", [three.key]],
      ["backlog", [two.key, one.key]],
    ]);
    const history = await listItemHistory(db(), member.actor, one.itemId);
    expect(history.filter((entry) => entry.field === "sprint").map((entry) => [entry.from, entry.to])).toEqual([
      ["S", null],
      [null, "S"],
    ]);
  });

  it("repeats a request once, and refuses viewers, epics, subtasks and bad lists", async () => {
    const row = await project();
    const sprintId = (await createSprint(db(), admin.actor, { projectId: row.id, name: "S" })).sprintId;
    const item = await createTestItem(member.actor, row.id);
    const key = randomUUID();
    const plan = (actor: Actor, itemIds: string[], requestKey = randomUUID()) =>
      planItems(db(), actor, { itemIds, sprintId, position: null, requestKey });
    await plan(member.actor, [item.itemId], key);
    await planInto(member.actor, null, [item.itemId]);
    // The same key again repeats the first answer without planning the item again.
    await plan(member.actor, [item.itemId], key);
    expect(await sprintOf(item.itemId)).toBeNull();

    expect(await refusal(() => plan(viewer.actor, [item.itemId]))).toBe("forbidden");
    const epic = await createTestItem(member.actor, row.id, { itemTypeId: await builtInTypeId("epic") });
    expect(await refusal(() => plan(member.actor, [epic.itemId]))).toBe("validation_failed");
    const subtask = await createTestItem(member.actor, row.id, { parentId: item.itemId });
    expect(await refusal(() => plan(member.actor, [subtask.itemId]))).toBe("validation_failed");
    expect(await refusal(() => plan(member.actor, []))).toBe("validation_failed");
    expect(await refusal(() => plan(member.actor, [item.itemId, item.itemId]))).toBe("validation_failed");
    expect(await refusal(() => plan(member.actor, [item.itemId, randomUUID()]))).toBe("not_found");
    expect(await sprintOf(item.itemId)).toBeNull();
  });

  it("puts a subtask in its parent's sprint, and creates items straight into a sprint", async () => {
    const row = await project();
    const sprintId = (await createSprint(db(), admin.actor, { projectId: row.id, name: "S" })).sprintId;
    const parent = await createTestItem(member.actor, row.id, { sprintId });
    const subtask = await createTestItem(member.actor, row.id, { parentId: parent.itemId });
    expect((await getItem(db(), member.actor, { id: parent.itemId })).sprint).toMatchObject({ id: sprintId, name: "S" });
    expect((await getItem(db(), member.actor, { id: subtask.itemId })).sprint).toMatchObject({ id: sprintId });
    const rows = (await backlog(member.actor, row.key)).rows;
    expect(rows.map((r) => r.key)).toEqual([parent.key]);
    expect(rows[0].subtasks).toBe(1);
    expect(
      await refusal(() => createTestItem(member.actor, row.id, { parentId: parent.itemId, sprintId })),
    ).toBe("validation_failed");
    expect(await refusal(() => createTestItem(member.actor, row.id, { sprintId: randomUUID() }))).toBe(
      "validation_failed",
    );
  });

  it(`refuses a sprint past ${MAX_SPRINT_ITEMS} items, counting hidden ones`, async () => {
    const row = await project();
    const sprintId = (await createSprint(db(), admin.actor, { projectId: row.id, name: "Full" })).sprintId;
    const template = await createTestItem(member.actor, row.id);
    const [base] = await db().select().from(workItems).where(eq(workItems.id, template.itemId));
    const { id: _id, number: _number, rank: _rank, ...rest } = base;
    void [_id, _number, _rank];
    await db()
      .insert(workItems)
      .values(
        Array.from({ length: MAX_SPRINT_ITEMS }, (_, i) => ({
          ...rest,
          number: 1000 + i,
          rank: `y${String(i).padStart(4, "0")}`,
          sprintId,
        })),
      );
    expect(await refusal(() => planInto(member.actor, sprintId, [template.itemId]))).toBe("sprint-full");
    expect(await refusal(() => createTestItem(member.actor, row.id, { sprintId }))).toBe("sprint-full");
  });
});

describe("completing a sprint (5.4, D6, C2)", () => {
  async function running() {
    const row = await project();
    const done = await createTestItem(member.actor, row.id);
    const open = await createTestItem(member.actor, row.id);
    const hidden = await createTestItem(member.actor, row.id, {
      restriction: { userIds: [member.user.id], groupIds: [] },
    });
    const sprintId = await runningSprint(admin.actor, row.id, []);
    await planInto(member.actor, sprintId, [done.itemId, open.itemId, hidden.itemId]);
    await finish(done.itemId, row.key);
    return { row, sprintId, done, open, hidden };
  }

  it("moves unfinished items, hidden ones too, to the backlog and keeps Done ones as the record", async () => {
    const { row, sprintId, done, open, hidden } = await running();
    // Counts show what the person can view (C2): the admin can't see the restricted item.
    const board = await getBoard(db(), admin.actor, { projectKey: row.key, filters: [], cards: 100 });
    expect(board.sprint).toMatchObject({ id: sprintId, done: 1, unfinished: 1 });

    await complete(sprintId, { kind: "backlog" });
    expect(await sprintRow(sprintId)).toMatchObject({ state: "completed" });
    expect(await sprintOf(done.itemId)).toBe(sprintId);
    expect(await sprintOf(open.itemId)).toBeNull();
    expect(await sprintOf(hidden.itemId)).toBeNull();
    expect(await sections(member.actor, row.key)).toEqual([["backlog", [open.key, hidden.key]]]);
    expect((await getBoard(db(), admin.actor, { projectKey: row.key, filters: [], cards: 100 })).cards).toEqual([]);
    const [audit] = await db()
      .select()
      .from(auditEvents)
      .where(and(eq(auditEvents.event, "sprints.completed"), eq(auditEvents.targetId, sprintId)));
    expect(audit.details).toEqual({ itemsMoved: 2, destination: "backlog", nextSprintId: null });
    expect(await refusal(() => complete(sprintId, { kind: "backlog" }))).toBe("not-active");
  });

  it("moves them to a planned sprint, or a new one placed first", async () => {
    const first = await running();
    const next = (await createSprint(db(), admin.actor, { projectId: first.row.id, name: "Next" })).sprintId;
    await complete(first.sprintId, { kind: "sprint", sprintId: next });
    expect(await sprintOf(first.open.itemId)).toBe(next);
    expect(await sprintOf(first.hidden.itemId)).toBe(next);

    const second = await running();
    await createSprint(db(), admin.actor, { projectId: second.row.id, name: "Later" });
    const key = randomUUID();
    const versionBefore = await sprintVersion(second.sprintId);
    const result = await complete(second.sprintId, { kind: "new", name: "Carry over" }, key);
    expect(result.nextSprintId).toBeDefined();
    expect(await sprintOf(second.open.itemId)).toBe(result.nextSprintId);
    expect((await backlog(member.actor, second.row.key)).sprints.map((sprint) => sprint.name)).toEqual([
      "Carry over",
      "Later",
    ]);
    // A retry with the same key gives the same answer and makes no second sprint.
    expect(
      await completeSprint(db(), admin.actor, {
        sprintId: second.sprintId,
        expectedVersion: versionBefore,
        destination: { kind: "new", name: "Carry over" },
        requestKey: key,
      }),
    ).toEqual(result);
    expect(
      await db().select().from(sprints).where(and(eq(sprints.projectId, second.row.id), eq(sprints.name, "Carry over"))),
    ).toHaveLength(1);

    const history = await db()
      .select()
      .from(workItemHistory)
      .where(and(eq(workItemHistory.itemId, second.hidden.itemId), eq(workItemHistory.field, "sprint")))
      .orderBy(asc(workItemHistory.occurredAt));
    expect(history.map((entry) => [entry.fromValue, entry.toValue])).toEqual([
      [null, second.sprintId],
      [second.sprintId, result.nextSprintId],
    ]);
  });

  it("refuses the active sprint itself, a stale version and people without manage", async () => {
    const { sprintId } = await running();
    expect(await refusal(() => complete(sprintId, { kind: "sprint", sprintId }))).toBe("validation_failed");
    expect(
      await refusal(() =>
        completeSprint(db(), admin.actor, {
          sprintId,
          expectedVersion: 0,
          destination: { kind: "backlog" },
          requestKey: randomUUID(),
        }),
      ),
    ).toBe("conflict");
    expect(
      await refusal(async () =>
        completeSprint(db(), member.actor, {
          sprintId,
          expectedVersion: await sprintVersion(sprintId),
          destination: { kind: "backlog" },
          requestKey: randomUUID(),
        }),
      ),
    ).toBe("forbidden");
  });
});

describe("estimates (5.5, D14)", () => {
  it("saves, totals and records them", async () => {
    const row = await project();
    const sprintId = (await createSprint(db(), admin.actor, { projectId: row.id, name: "S" })).sprintId;
    const a = await createTestItem(member.actor, row.id, { estimate: "2.5", sprintId });
    const b = await createTestItem(member.actor, row.id, { sprintId });
    await createTestItem(member.actor, row.id, { estimate: 8 });
    expect(await refusal(() => createTestItem(member.actor, row.id, { estimate: "-1" }))).toBe("validation_failed");

    await updateItemField(db(), member.actor, { itemId: b.itemId, field: "estimate", shown: null, value: "0.5" });
    expect((await getItem(db(), member.actor, { id: b.itemId })).estimate).toBe(0.5);
    expect(
      await updateItemField(db(), member.actor, { itemId: b.itemId, field: "estimate", shown: null, value: "1" }),
    ).toMatchObject({ outcome: "conflict", current: 0.5 });
    await expect(
      updateItemField(db(), member.actor, { itemId: b.itemId, field: "estimate", shown: 0.5, value: "1.234" }),
    ).rejects.toMatchObject({ code: "validation_failed" });

    const data = await backlog(member.actor, row.key);
    expect(data.project.estimateUnit).toBe("points");
    expect(data.sprints[0].totals).toEqual({ count: 2, estimate: 3, unestimated: 0, matching: 2 });
    expect(data.backlog.totals).toEqual({ count: 1, estimate: 8, unestimated: 0, matching: 1 });
    const history = await listItemHistory(db(), member.actor, a.itemId);
    expect(history.find((entry) => entry.field === "estimate")).toMatchObject({ from: null, to: "2.5" });
  });
});

describe("the backlog's reads (D8, D12, D23)", () => {
  it("filters by text and quick filter, keeping totals of everything", async () => {
    const row = await project();
    const mine = await createTestItem(member.actor, row.id, { summary: "Fix 100% of the login", assigneeUserId: member.user.id });
    const other = await createTestItem(member.actor, row.id, { summary: "Write docs" });
    const number = Number(other.key.split("-")[1]);
    expect((await backlog(member.actor, row.key, [], "100%")).rows.map((r) => r.key)).toEqual([mine.key]);
    expect((await backlog(member.actor, row.key, [], String(number))).rows.map((r) => r.key)).toEqual([other.key]);
    expect((await backlog(member.actor, row.key, [], other.key.toLowerCase())).rows.map((r) => r.key)).toEqual([
      other.key,
    ]);
    const filtered = await backlog(member.actor, row.key, ["mine"]);
    expect(filtered.rows.map((r) => r.key)).toEqual([mine.key]);
    expect(filtered.backlog.totals).toMatchObject({ count: 2, matching: 1 });

    expect(
      (await getBacklogRow(db(), member.actor, { projectKey: row.key, itemId: other.itemId, view: { ...view, filters: ["mine"] } }))
        .row,
    ).toBeNull();
    expect(
      (await getBacklogRow(db(), member.actor, { projectKey: row.key, itemId: mine.itemId, view })).row,
    ).toMatchObject({ key: mine.key, section: "backlog", position: 1 });
  });

  it("leaves Done items out of the backlog, and has none for Basic or plain Kanban projects", async () => {
    const row = await project();
    const item = await createTestItem(member.actor, row.id);
    await finish(item.itemId, row.key);
    expect((await backlog(member.actor, row.key)).rows).toEqual([]);
    for (const template of ["basic", "kanban"] as const) {
      const other = await project(template);
      expect(await refusal(() => backlog(member.actor, other.key))).toBe("not_found");
    }
  });
});

describe("the Scrum board shows the running sprint (D16)", () => {
  it("shows no cards without one, then the sprint's cards and their subtasks", async () => {
    const row = await project();
    const parent = await createTestItem(member.actor, row.id);
    const loose = await createTestItem(member.actor, row.id);
    const board = () => getBoard(db(), member.actor, { projectKey: row.key, filters: [], cards: 100 });
    expect((await board()).sprint).toBeNull();
    expect((await board()).cards).toEqual([]);

    const sprintId = await runningSprint(admin.actor, row.id, [parent.itemId]);
    const subtask = await createTestItem(member.actor, row.id, { parentId: parent.itemId });
    const shown = await board();
    expect(shown.sprint).toMatchObject({ id: sprintId, name: "Sprint" });
    expect(shown.cards.map((card) => card.key).sort()).toEqual([parent.key, subtask.key].sort());
    expect(shown.cards.map((card) => card.id)).not.toContain(loose.itemId);
    const card = await getBoardCard(db(), member.actor, {
      projectKey: row.key,
      filters: [],
      cards: 100,
      itemId: loose.itemId,
    });
    expect(card.card).toBeNull();
    expect(card.columns.reduce((total, column) => total + column.count, 0)).toBe(2);
  });
});

describe("a Kanban backlog (5.6, D17)", () => {
  it("takes the board's first column off the board and ranks it in the backlog", async () => {
    const row = await project("kanban");
    const one = await createTestItem(member.actor, row.id);
    const two = await createTestItem(member.actor, row.id);
    const settings = await getBoardSettings(db(), admin.actor, { projectKey: row.key });
    expect(settings.board.backlogEnabled).toBe(false);
    await saveBoardSettings(db(), admin.actor, {
      projectId: row.id,
      expectedVersion: settings.board.version,
      settings: { columns: settings.columns, hideDoneAfterDays: 14, backlogEnabled: true },
    });
    const [saved] = await db().select().from(boards).where(eq(boards.projectId, row.id));
    expect(saved.backlogEnabled).toBe(true);

    const board = await getBoard(db(), member.actor, { projectKey: row.key, filters: [], cards: 100 });
    expect(board.backlogColumn).toBe("Backlog");
    expect(board.columns.map((column) => column.name)).not.toContain("Backlog");
    expect(board.cards).toEqual([]);

    const data = await backlog(member.actor, row.key);
    expect(data.kind).toBe("kanban");
    expect(data.kanban?.columnName).toBe("Backlog");
    expect(data.rows.map((r) => r.key)).toEqual([one.key, two.key]);
    await planItems(db(), member.actor, {
      itemIds: [two.itemId],
      sprintId: null,
      position: { beforeItemId: one.itemId },
      requestKey: randomUUID(),
    });
    expect((await backlog(member.actor, row.key)).rows.map((r) => r.key)).toEqual([two.key, one.key]);
    // No sprints here, and ranking needs a place.
    expect(
      await refusal(() =>
        planItems(db(), member.actor, { itemIds: [two.itemId], sprintId: null, position: null, requestKey: randomUUID() }),
      ),
    ).toBe("validation_failed");
  });

  it("refuses a backlog on a Scrum board", async () => {
    const scrum = await project("scrum");
    const settings = await getBoardSettings(db(), admin.actor, { projectKey: scrum.key });
    await expect(
      saveBoardSettings(db(), admin.actor, {
        projectId: scrum.id,
        expectedVersion: settings.board.version,
        settings: { columns: settings.columns, hideDoneAfterDays: null, backlogEnabled: true },
      }),
    ).rejects.toMatchObject({ code: "validation_failed" });
  });
});
