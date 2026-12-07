import { randomUUID } from "node:crypto";

import { and, eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { getDatabase } from "@/db";
import { organizations, workflowStatuses, workflows, workItems } from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import type { Actor } from "@/modules/permissions/authorize";
import { localDay } from "@/modules/reports/report-rules";
import {
  getBurndown,
  getControlChart,
  getCreatedVsResolved,
  getCumulativeFlow,
  getSprintReport,
  getVelocity,
  listReports,
} from "@/modules/reports/reports";
import { setItemRestriction } from "@/modules/work-items/restrictions";
import { updateItemField } from "@/modules/work-items/work-items";
import { completeSprint } from "@/workflows/complete-sprint";
import { moveCard } from "@/workflows/move-card";

import { actorFor, createUser } from "../../helpers/accounts";
import { createTestItem } from "../../helpers/items";
import { createProjectRow, createSbuRow, grantRole } from "../../helpers/projects";
import { planInto, runningSprint, sprintVersion } from "../../helpers/sprints";

// Reports (14.1, 14.4, Phase 16 D5 to D13) against PostgreSQL, fed by the real commands.

const db = () => getDatabase();
async function today(): Promise<string> {
  const [row] = await db().select({ timeZone: organizations.timeZone }).from(organizations).limit(1);
  return localDay(Date.now(), row.timeZone);
}

async function person(options: { admin?: boolean } = {}) {
  const user = await createUser(options);
  return { user, actor: await actorFor(user) };
}
type Person = Awaited<ReturnType<typeof person>>;

async function code(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
    return "ok";
  } catch (error) {
    if (error instanceof AppError) return error.code;
    throw error;
  }
}

let lead: Person;
let member: Person;
let reader: Person;
let stranger: Person;
let orgAdmin: Person;
let sbuId: string;

beforeAll(async () => {
  lead = await person();
  member = await person();
  reader = await person();
  stranger = await person();
  orgAdmin = await person({ admin: true });
  sbuId = (await createSbuRow([member.user, reader.user], [lead.user])).id;
});

async function project(template: "scrum" | "kanban" | "basic" = "scrum") {
  const row = await createProjectRow(sbuId, lead.user, template);
  await grantRole(row.id, { type: "user", id: lead.user.id }, "administrator");
  await grantRole(row.id, { type: "user", id: member.user.id }, "member");
  await grantRole(row.id, { type: "user", id: reader.user.id }, "viewer");
  return row;
}

async function statusOf(projectId: string, category: "todo" | "in_progress" | "done") {
  const [row] = await db()
    .select({ id: workflowStatuses.id })
    .from(workflowStatuses)
    .innerJoin(workflows, eq(workflows.id, workflowStatuses.workflowId))
    .where(and(eq(workflows.projectId, projectId), eq(workflowStatuses.category, category), sql`${workflowStatuses.removedAt} is null`))
    .limit(1);
  return row.id;
}

/** Moves an item to the first status of a category, through the board's command. */
async function moveTo(actor: Actor, projectId: string, itemId: string, category: "todo" | "in_progress" | "done") {
  const [row] = await db().select({ statusId: workItems.statusId }).from(workItems).where(eq(workItems.id, itemId));
  await moveCard(db(), actor, {
    itemId,
    shownStatusId: row.statusId,
    toStatusId: await statusOf(projectId, category),
    position: null,
    requestKey: randomUUID(),
  });
}

async function estimate(itemId: string, value: string) {
  await updateItemField(db(), member.actor, { itemId, field: "estimate", shown: null, value });
}

const restrictToMember = (itemId: string) =>
  setItemRestriction(db(), member.actor, { itemId, members: { userIds: [member.user.id, lead.user.id], groupIds: [] } });

/**
 * A Scrum project with a sprint of three estimated items and one restricted to the member: A (3)
 * done, B (5) in progress, C (2) to do and the restricted R (8) done.
 */
async function sprintProject() {
  const row = await project();
  const a = await createTestItem(member.actor, row.id, { summary: "Alpha" });
  const b = await createTestItem(member.actor, row.id, { summary: "Bravo" });
  const c = await createTestItem(member.actor, row.id, { summary: "Charlie" });
  const r = await createTestItem(member.actor, row.id, { summary: "Restricted secret" });
  await estimate(a.itemId, "3");
  await estimate(b.itemId, "5");
  await estimate(c.itemId, "2");
  await estimate(r.itemId, "8");
  await restrictToMember(r.itemId);
  const sprintId = await runningSprint(lead.actor, row.id, [a.itemId, b.itemId, c.itemId, r.itemId]);
  await moveTo(member.actor, row.id, a.itemId, "done");
  await moveTo(member.actor, row.id, b.itemId, "in_progress");
  await moveTo(member.actor, row.id, r.itemId, "done");
  return { row, sprintId, a, b, c, r };
}

describe("which reports a project has (D5)", () => {
  it("gives Scrum projects all six and Kanban and Basic the three without sprints", async () => {
    const scrum = await project("scrum");
    const kanban = await project("kanban");
    const basic = await project("basic");
    expect((await listReports(db(), reader.actor, { projectKey: scrum.key })).kinds).toEqual([
      "burndown",
      "velocity",
      "sprint",
      "cumulative-flow",
      "created-resolved",
      "control-chart",
    ]);
    for (const row of [kanban, basic]) {
      expect((await listReports(db(), reader.actor, { projectKey: row.key })).kinds).toEqual([
        "cumulative-flow",
        "created-resolved",
        "control-chart",
      ]);
      expect(await code(() => getBurndown(db(), reader.actor, { projectKey: row.key, unit: "estimate" }))).toBe("not_found");
      expect(await code(() => getVelocity(db(), reader.actor, { projectKey: row.key, unit: "estimate" }))).toBe("not_found");
    }
  });

  it("refuses people who can't browse the project, organization admins included, as not found", async () => {
    const row = await project();
    for (const outsider of [stranger, orgAdmin]) {
      expect(await code(() => listReports(db(), outsider.actor, { projectKey: row.key }))).toBe("not_found");
      expect(await code(() => getBurndown(db(), outsider.actor, { projectKey: row.key, unit: "estimate" }))).toBe("not_found");
      expect(
        await code(() => getCumulativeFlow(db(), outsider.actor, { projectKey: row.key, typeIds: [] })),
      ).toBe("not_found");
    }
    expect(await code(() => listReports(db(), stranger.actor, { projectKey: "NOPE1" }))).toBe("not_found");
    expect(await code(() => listReports(db(), null, { projectKey: row.key }))).toBe("unauthenticated");
  });
});

describe("sprint burndown (D7)", () => {
  it("starts at the sprint's committed estimate and falls as work is done, counting only what the reader can view", async () => {
    const { row, sprintId } = await sprintProject();
    const forMember = await getBurndown(db(), member.actor, { projectKey: row.key, unit: "estimate" });
    expect(forMember.sprint?.id).toBe(sprintId);
    expect(forMember.report?.start).toEqual({ remaining: 18, scope: 18 });
    const day = await today();
    const now = (report: { points: { day: string; remaining: number | null }[] } | null | undefined) =>
      report?.points.find((point) => point.day === day)?.remaining;
    expect(now(forMember.report)).toBe(7);
    // Days still to come have no value yet.
    expect(forMember.report?.points.at(-1)?.remaining).toBeNull();
    expect(forMember.report?.guide.value).toBe(18);

    // The reader can't view R, so it counts neither at the start nor when done (14.4).
    const forReader = await getBurndown(db(), reader.actor, { projectKey: row.key, unit: "estimate" });
    expect(forReader.report?.start).toEqual({ remaining: 10, scope: 10 });
    expect(now(forReader.report)).toBe(7);
    const byCount = await getBurndown(db(), reader.actor, { projectKey: row.key, unit: "count" });
    expect(byCount.report?.start.remaining).toBe(3);
    expect(now(byCount.report)).toBe(2);
  });

  it("lists items added after the start as scope changes, and missing estimates as 0", async () => {
    const { row, sprintId } = await sprintProject();
    const late = await createTestItem(member.actor, row.id, { summary: "Late" });
    await planInto(lead.actor, sprintId, [late.itemId]);
    const report = (await getBurndown(db(), reader.actor, { projectKey: row.key, unit: "estimate" })).report!;
    expect(report.changes).toEqual([expect.objectContaining({ kind: "added", amount: 0, key: expect.stringMatching(/-\d+$/) })]);
    expect(report.missingEstimates).toBe(1);
  });

  it("shows no report before a sprint starts", async () => {
    const row = await project();
    const data = await getBurndown(db(), reader.actor, { projectKey: row.key, unit: "estimate" });
    expect(data.sprint).toBeNull();
    expect(data.report).toBeNull();
  });
});

describe("velocity and sprint report (D8, D9)", () => {
  it("counts what each completed sprint committed and finished, and lists items by outcome", async () => {
    const { row, sprintId, a, b, c } = await sprintProject();
    await completeSprint(db(), lead.actor, {
      sprintId,
      expectedVersion: await sprintVersion(sprintId),
      destination: { kind: "backlog" },
      requestKey: randomUUID(),
    });

    const forMember = await getVelocity(db(), member.actor, { projectKey: row.key, unit: "estimate" });
    expect(forMember.rows).toEqual([expect.objectContaining({ sprintId, committed: 18, completed: 11 })]);
    expect(forMember.average).toBe(11);
    const forReader = await getVelocity(db(), reader.actor, { projectKey: row.key, unit: "estimate" });
    expect(forReader.rows).toEqual([expect.objectContaining({ sprintId, committed: 10, completed: 3 })]);

    const report = await getSprintReport(db(), reader.actor, { projectKey: row.key, sprintId, unit: "estimate" });
    const ids = (list: { itemId: string }[]) => list.map((entry) => entry.itemId);
    expect(ids(report.report!.completed)).toEqual([a.itemId]);
    expect(ids(report.report!.notCompleted).sort()).toEqual([b.itemId, c.itemId].sort());
    expect(report.report!.removed).toEqual([]);
    expect(JSON.stringify(report)).not.toContain("Restricted secret");
  });

  it("refuses a sprint from another project as not found", async () => {
    const first = await sprintProject();
    const other = await project();
    expect(
      await code(() => getSprintReport(db(), reader.actor, { projectKey: other.key, sprintId: first.sprintId, unit: "count" })),
    ).toBe("not_found");
  });
});

describe("cumulative flow, created vs resolved and control chart (D10 to D12)", () => {
  it("counts each viewable item in its status at the end of today", async () => {
    const { row } = await sprintProject();
    const flow = await getCumulativeFlow(db(), reader.actor, { projectKey: row.key, typeIds: [] });
    expect(flow.range.refused).toBe(false);
    expect(flow.points).toHaveLength(30);
    const last = flow.points.at(-1)!;
    expect(Object.values(last.counts).reduce((sum, n) => sum + n, 0)).toBe(3);
    const done = await statusOf(row.id, "done");
    expect(last.counts[done]).toBe(1);
    // Before the items existed, nothing is counted.
    expect(Object.values(flow.points[0].counts).reduce((sum, n) => sum + n, 0)).toBe(0);

    const memberFlow = await getCumulativeFlow(db(), member.actor, { projectKey: row.key, typeIds: [] });
    expect(memberFlow.points.at(-1)!.counts[done]).toBe(2);
  });

  it("counts created and resolved today, and refuses a backwards or too long range with the default", async () => {
    const { row } = await sprintProject();
    const data = await getCreatedVsResolved(db(), reader.actor, { projectKey: row.key, typeIds: [], cumulative: false });
    expect(data.rows.at(-1)).toMatchObject({ created: 3, resolved: 1 });
    const added = await getCreatedVsResolved(db(), reader.actor, { projectKey: row.key, typeIds: [], cumulative: true });
    expect(added.rows.at(-1)).toMatchObject({ created: 3, resolved: 1 });

    const backwards = await getCreatedVsResolved(db(), reader.actor, {
      projectKey: row.key,
      from: "2026-05-01",
      to: "2026-04-01",
      typeIds: [],
      cumulative: false,
    });
    expect(backwards.range.refused).toBe(true);
    const long = await getCreatedVsResolved(db(), reader.actor, {
      projectKey: row.key,
      from: "2024-01-01",
      to: "2025-06-01",
      typeIds: [],
      cumulative: false,
    });
    expect(long.range.refused).toBe(true);
    const weekly = await getCreatedVsResolved(db(), reader.actor, {
      projectKey: row.key,
      from: "2026-01-01",
      to: "2026-06-30",
      typeIds: [],
      cumulative: false,
    });
    expect(weekly.weekly).toBe(true);
  });

  it("measures items from starting work to done, leaving out those that skipped starting", async () => {
    const { row, b } = await sprintProject();
    await moveTo(member.actor, row.id, b.itemId, "done");
    const chart = await getControlChart(db(), reader.actor, { projectKey: row.key, typeIds: [] });
    // B started and finished; A went straight to Done.
    expect(chart.points.map((point) => point.itemId)).toEqual([b.itemId]);
    expect(chart.points[0].days).toBeGreaterThanOrEqual(0);
    expect(chart.skipped).toBe(1);
    expect(JSON.stringify(chart)).not.toContain("Restricted secret");
  });

  it("filters by item type, ignoring types the project doesn't use", async () => {
    const { row } = await sprintProject();
    const flow = await getCumulativeFlow(db(), reader.actor, { projectKey: row.key, typeIds: [randomUUID()] });
    expect(flow.chosenTypes).toEqual([]);
    expect(Object.values(flow.points.at(-1)!.counts).reduce((sum, n) => sum + n, 0)).toBe(3);
  });

});
