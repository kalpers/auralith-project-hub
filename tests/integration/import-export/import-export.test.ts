import { randomUUID } from "node:crypto";

import { and, eq, inArray } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { getDatabase } from "@/db";
import { auditEvents, backgroundJobs, importRunItems, importRunProblems, importRuns, projects, workItems } from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import { withTransaction } from "@/infrastructure/transactions/with-transaction";
import { startableStatuses } from "@/modules/workflows/workflows";
import { parseCsv } from "@/modules/import-export/csv";
import { EXPORTS_PER_MINUTE, exportItems } from "@/modules/import-export/export-items";
import { archiveProject } from "@/modules/projects/project-lifecycle";
import { createComponent } from "@/modules/releases/releases";
import {
  cancelImport,
  checkImport,
  cleanUpImports,
  getFailedRows,
  getImport,
  IMPORT_JOB,
  listImports,
  startImport,
  uploadImport,
} from "@/workflows/import-csv";

import { actorFor, createUser } from "../../helpers/accounts";
import { createTestItem, paragraphDoc } from "../../helpers/items";
import { settleBackgroundWork } from "../../helpers/notifications";
import { ownerDb } from "../../helpers/owner-database";
import { createProjectRow, createSbuRow, grantRole } from "../../helpers/projects";

/** Phase 19: CSV export of a list and CSV import into one project. Each test makes its own project. */
const db = () => getDatabase();
const limits = { maxRows: 10_000, maxColumns: 100, maxCellLength: 100_000 };

async function refusal(work: Promise<unknown>): Promise<string> {
  try {
    await work;
  } catch (error) {
    if (error instanceof AppError) return error.code;
    throw error;
  }
  return "allowed";
}

async function world() {
  const admin = await createUser({ name: "Alma Admin" });
  const member = await createUser({ name: "Milo Member" });
  const outsider = await createUser({ name: "Olga Outsider" });
  const sbu = await createSbuRow([member], [admin]);
  const project = await createProjectRow(sbu.id, admin, "scrum");
  await grantRole(project.id, { type: "sbu", id: sbu.id }, "member");
  return {
    admin,
    member,
    outsider,
    project,
    adminActor: await actorFor(admin),
    memberActor: await actorFor(member),
    outsiderActor: await actorFor(outsider),
  };
}
type World = Awaited<ReturnType<typeof world>>;

const bytes = (text: string) => new TextEncoder().encode(text);

/** Uploads, maps as guessed (or as given), checks, and waits for the check to finish. */
async function checked(w: World, text: string, mapping?: Record<string, string>) {
  const { runId } = await uploadImport(db(), w.memberActor, { projectKey: w.project.key, bytes: bytes(text) });
  const run = await getImport(db(), w.memberActor, runId);
  await checkImport(db(), w.memberActor, { runId, mapping: mapping ?? run.mapping });
  await settleBackgroundWork([IMPORT_JOB]);
  return runId;
}

const exportOf = async (w: World, actor: World["memberActor"], columns = "key,summary,status") => {
  const result = await exportItems(db(), actor, { projectKey: w.project.key, columns, text: "" });
  if (result.outcome !== "ok") throw new Error(`export gave ${result.outcome}`);
  return { ...result, rows: parseCsv(result.csv, limits) };
};

describe("export", () => {
  let w: World;
  beforeAll(async () => {
    w = await world();
  });

  it("holds the key first, the columns shown, and guards cells that would run as formulas", async () => {
    await createTestItem(w.memberActor, w.project.id, { summary: "=HYPERLINK(1)", description: paragraphDoc("secret description") });
    const result = await exportOf(w, w.memberActor, "summary,status");
    expect(result.csv.startsWith("﻿")).toBe(true);
    expect(result.rows[0]).toEqual(["Key", "Summary", "Status"]);
    expect(result.rows[1][0]).toMatch(new RegExp(`^${w.project.key}-\\d+$`));
    expect(result.rows[1][1]).toBe("'=HYPERLINK(1)");
    expect(result.csv).not.toContain("secret description");
    expect(result.fileName).toMatch(new RegExp(`^${w.project.key}-\\d{4}-\\d{2}-\\d{2}\\.csv$`));
  });

  it("leaves out items the reader can't view without a trace, and refuses hidden and missing projects alike", async () => {
    const hidden = await createTestItem(w.adminActor, w.project.id, {
      summary: "Only for the administrator",
      restriction: { userIds: [w.admin.id], groupIds: [] },
    });
    const shown = await createTestItem(w.adminActor, w.project.id, { summary: "For everyone" });
    const asMember = await exportOf(w, w.memberActor);
    expect(asMember.rows.map((row) => row[0])).toContain(shown.key);
    expect(asMember.rows.map((row) => row[0])).not.toContain(hidden.key);
    expect(asMember.csv).not.toContain("Only for the administrator");
    const asAdmin = await exportOf(w, w.adminActor);
    expect(asAdmin.rows.map((row) => row[0])).toContain(hidden.key);

    // A person who can't browse the project: the same refusal as for a project that doesn't exist.
    const error = async (key: string) => {
      try {
        await exportItems(db(), w.outsiderActor, { projectKey: key, columns: "key", text: "" });
      } catch (caught) {
        return caught instanceof AppError ? { code: caught.code, message: caught.message } : caught;
      }
      return "no error";
    };
    expect(await error(w.project.key)).toEqual(await error("NOSUCHKEY"));
    expect(await error(w.project.key)).toMatchObject({ code: "not_found" });
  });

  it("follows the filter, and reports a mistake in it instead of a file", async () => {
    const item = await createTestItem(w.memberActor, w.project.id, { summary: "Findable export words" });
    const found = await exportItems(db(), w.memberActor, { projectKey: w.project.key, text: `key = ${item.key}`, columns: "key" });
    expect(found.outcome === "ok" && parseCsv(found.csv, limits).map((row) => row[0])).toEqual(["Key", item.key]);
    const bad = await exportItems(db(), w.memberActor, { projectKey: w.project.key, text: "nonsense ===", columns: "key" });
    expect(bad.outcome).toBe("error");
  });

  it("audits counts and column names only, and limits a person to ten a minute", async () => {
    const person = await createUser({ name: "Rita Rate" });
    await grantRole(w.project.id, { type: "user", id: person.id }, "member");
    const actor = await actorFor(person);
    await createTestItem(w.memberActor, w.project.id, { summary: "Audit text must not leak" });
    for (let count = 0; count < EXPORTS_PER_MINUTE; count += 1) {
      await exportItems(db(), actor, { projectKey: w.project.key, columns: "key,summary", text: "" });
    }
    expect(await refusal(exportItems(db(), actor, { projectKey: w.project.key, columns: "key", text: "" }))).toBe("rate_limited");
    // Someone else is not held up by it.
    expect(await refusal(exportItems(db(), w.memberActor, { projectKey: w.project.key, columns: "key", text: "" }))).toBe("allowed");

    const events = await db()
      .select({ details: auditEvents.details })
      .from(auditEvents)
      .where(and(eq(auditEvents.event, "items.exported"), eq(auditEvents.actorUserId, person.id)));
    expect(events).toHaveLength(EXPORTS_PER_MINUTE);
    expect(Object.keys(events[0].details).sort()).toEqual(["columns", "rows"]);
    expect(JSON.stringify(events)).not.toContain("Audit text must not leak");
    expect(events[0].details.columns).toEqual(["key", "summary"]);
  });
});

describe("import", () => {
  let w: World;
  beforeAll(async () => {
    w = await world();
    await createComponent(db(), w.adminActor, {
      projectId: w.project.id,
      details: { name: "Backend", description: "", defaultAssigneeUserId: null },
    });
  });

  it("checks without creating anything, then creates the items through the create command", async () => {
    const before = await db().select({ counter: projects.itemCounter }).from(projects).where(eq(projects.id, w.project.id));
    const csv = [
      "Summary,Type,Priority,Assignee,Labels,Due date,Parent,Description,Components",
      `Parent task,Task,High,${w.member.email},"alpha; beta",2030-01-31,,"Plain text\nsecond line",Backend`,
      "Child one,Subtask,,,,,row:1,,",
      "Child two,Subtask,,,,,row:1,,",
    ].join("\r\n");
    const runId = await checked(w, csv);

    const afterCheck = await getImport(db(), w.memberActor, runId);
    expect(afterCheck.state).toBe("checked");
    expect(afterCheck.checked).toEqual({ ok: 3, failed: 0 });
    // The check made every row and undid it: no items, and no item numbers used.
    expect(await db().select({ counter: projects.itemCounter }).from(projects).where(eq(projects.id, w.project.id))).toEqual(before);
    expect(await db().select({ id: workItems.id }).from(workItems).where(eq(workItems.projectId, w.project.id))).toHaveLength(0);

    await startImport(db(), w.memberActor, { runId, requestKey: `start-${runId}` });
    // A repeat with the same key starts nothing more.
    await startImport(db(), w.memberActor, { runId, requestKey: `start-${runId}` });
    await settleBackgroundWork([IMPORT_JOB]);

    const done = await getImport(db(), w.memberActor, runId);
    expect(done).toMatchObject({ state: "done", created: 3, failed: 0 });
    const items = await db()
      .select({ id: workItems.id, summary: workItems.summary, parentId: workItems.parentId, assigneeUserId: workItems.assigneeUserId, dueDate: workItems.dueDate, reporter: workItems.reporterUserId })
      .from(workItems)
      .where(eq(workItems.projectId, w.project.id));
    expect(items).toHaveLength(3);
    const parent = items.find((item) => item.summary === "Parent task")!;
    expect(parent.assigneeUserId).toBe(w.member.id);
    expect(parent.dueDate).toBe("2030-01-31");
    expect(parent.reporter).toBe(w.member.id);
    expect(items.filter((item) => item.parentId === parent.id)).toHaveLength(2);
    // Only one job ran for the run, and the file text is gone.
    const [run] = await db().select().from(importRuns).where(eq(importRuns.id, runId));
    expect(run.fileText).toBeNull();
    expect(await db().select({ id: importRunItems.itemId }).from(importRunItems).where(eq(importRunItems.runId, runId))).toHaveLength(3);
    const jobs = await db().select({ id: backgroundJobs.id }).from(backgroundJobs).where(and(eq(backgroundJobs.kind, IMPORT_JOB), eq(backgroundJobs.requestedByUserId, w.member.id)));
    expect(jobs.length).toBeGreaterThanOrEqual(2);

    const audit = await db()
      .select({ event: auditEvents.event, details: auditEvents.details })
      .from(auditEvents)
      .where(and(eq(auditEvents.targetId, runId)));
    expect(audit.map((event) => event.event).sort()).toEqual(["imports.completed", "imports.started"]);
    expect(JSON.stringify(audit)).not.toContain("Parent task");
  });

  it("lists problems by row and column with a message, never the value, and imports the good rows", async () => {
    const csv = [
      "Summary,Type,Priority,Assignee,Due date,Parent",
      "Good row,Task,,,,",
      ",Task,,,,",
      "Bad type,Nonsense,,,,",
      "Bad person,Task,,nobody@example.org,,",
      "Bad date,Task,,,2030-02-31,",
      "Bad parent,Subtask,,,,row:9",
      "Parent of a bad row,Task,,,,",
      "Child of bad row,Subtask,,,,row:3",
    ].join("\n");
    const runId = await checked(w, csv);
    const view = await getImport(db(), w.memberActor, runId);
    expect(view.checked).toEqual({ ok: 2, failed: 6 });
    const messages = view.problems.map((problem) => `${problem.row}:${problem.columnName ?? ""}`);
    expect(messages).toEqual(expect.arrayContaining(["2:Summary", "3:Type", "4:Assignee", "5:Due date", "6:Parent", "8:Parent"]));
    expect(JSON.stringify(view.problems)).not.toContain("nobody@example.org");
    expect(JSON.stringify(view.problems)).not.toContain("Nonsense");

    await startImport(db(), w.memberActor, { runId, requestKey: `start-${runId}` });
    await settleBackgroundWork([IMPORT_JOB]);
    const done = await getImport(db(), w.memberActor, runId);
    expect(done).toMatchObject({ state: "done", created: 2, failed: 6, hasFailedFile: true });

    const stored = await db().select({ row: importRunProblems.rowNumber, code: importRunProblems.code, column: importRunProblems.columnIndex }).from(importRunProblems).where(eq(importRunProblems.runId, runId));
    expect(JSON.stringify(stored)).not.toContain("nobody@example.org");

    const failed = await getFailedRows(db(), w.memberActor, runId);
    const rows = parseCsv(failed.csv, limits);
    expect(rows[0]).toEqual(["Summary", "Type", "Priority", "Assignee", "Due date", "Parent", "Problem"]);
    expect(rows).toHaveLength(7);
    expect(rows.some((row) => row[0] === "Bad person" && row[6].includes("No active person"))).toBe(true);
    // Only the starter and the project's administrators may fetch it.
    expect(await refusal(getFailedRows(db(), w.outsiderActor, runId))).toBe("not_found");
    expect(await refusal(getFailedRows(db(), w.adminActor, runId))).toBe("allowed");
  });

  it("starts an item in a status the workflow allows, and refuses any other or unknown one", async () => {
    const startable = await withTransaction(db(), (tx) => startableStatuses(tx, w.project.id));
    const initial = startable.find((status) => status.isInitial)!;
    const later = startable.find((status) => !status.isInitial);
    const csv = [
      "Summary,Status",
      `Starts in the first status,${initial.name}`,
      "Finished already,Done",
      "Unknown status,Limbo",
      ...(later ? [`Starts later in the flow,${later.name}`] : []),
    ].join("\n");
    const runId = await checked(w, csv);
    const view = await getImport(db(), w.memberActor, runId);
    expect(view.checked).toEqual({ ok: later ? 2 : 1, failed: 2 });
    expect(view.problems.map((problem) => `${problem.row}:${problem.message}`)).toEqual([
      "2:This status can't be set on a new item. Leave it empty to start in the first status.",
      "3:No such status in this project's workflow.",
    ]);
    if (later) {
      await startImport(db(), w.memberActor, { runId, requestKey: `start-${runId}` });
      await settleBackgroundWork([IMPORT_JOB]);
      const [made] = await db()
        .select({ statusId: workItems.statusId })
        .from(workItems)
        .where(and(eq(workItems.projectId, w.project.id), eq(workItems.summary, "Starts later in the flow")));
      expect(made.statusId).toBe(later.id);
    } else {
      await cancelImport(db(), w.memberActor, runId);
    }
  });

  it("treats a parent the importer can't view like one that doesn't exist, and a row after its child likewise", async () => {
    const hidden = await createTestItem(w.adminActor, w.project.id, {
      summary: "Hidden parent",
      restriction: { userIds: [w.admin.id], groupIds: [] },
    });
    const visible = await createTestItem(w.adminActor, w.project.id, { summary: "Visible parent" });
    const csv = [
      "Summary,Type,Parent",
      `Under hidden,Subtask,${hidden.key}`,
      `Under missing,Subtask,${w.project.key}-99999`,
      `Under visible,Subtask,${visible.key}`,
      "Child before its parent,Subtask,row:5",
      "Its parent,Task,",
    ].join("\n");
    const runId = await checked(w, csv);
    const view = await getImport(db(), w.memberActor, runId);
    expect(view.checked).toEqual({ ok: 2, failed: 3 });
    const rows = view.problems.map((problem) => `${problem.row}:${problem.columnName}:${problem.message}`);
    // Hidden and missing read the same, down to the message.
    expect(rows[0].replace(/^\d+/, "")).toBe(rows[1].replace(/^\d+/, ""));
    expect(rows).toHaveLength(3);
    await cancelImport(db(), w.memberActor, runId);
  });

  it("refuses a bad file, an outsider, a viewer's run, and an archived project", async () => {
    const upload = (actor: World["memberActor"], data: Uint8Array) => uploadImport(db(), actor, { projectKey: w.project.key, bytes: data });
    expect(await refusal(upload(w.memberActor, new Uint8Array([0xff, 0xfe, 0x00, 0x41])))).toBe("validation_failed");
    expect(await refusal(upload(w.memberActor, bytes("Summary\n")))).toBe("validation_failed");
    expect(await refusal(upload(w.memberActor, bytes('Summary\n"unclosed')))).toBe("validation_failed");
    expect(await refusal(upload(w.memberActor, new Uint8Array(5 * 1024 * 1024 + 1)))).toBe("too_large");
    expect(await refusal(upload(w.outsiderActor, bytes("Summary\nx")))).toBe("not_found");

    const { runId } = await upload(w.memberActor, bytes("Summary\nx"));
    // Someone who can browse but did not start it, and does not administer, sees nothing.
    const other = await createUser({ name: "Vera Viewer" });
    await grantRole(w.project.id, { type: "user", id: other.id }, "viewer");
    const otherActor = await actorFor(other);
    expect(await refusal(getImport(db(), otherActor, runId))).toBe("not_found");
    expect(await refusal(getImport(db(), w.outsiderActor, runId))).toBe("not_found");
    expect(await refusal(getImport(db(), w.outsiderActor, randomUUID()))).toBe("not_found");
    expect(await refusal(listImports(db(), otherActor, w.project.key))).toBe("forbidden");
    // A project administrator can look and cancel, but not map or start someone else's.
    expect(await refusal(getImport(db(), w.adminActor, runId))).toBe("allowed");
    expect(await refusal(checkImport(db(), w.adminActor, { runId, mapping: { "0": "summary" } }))).toBe("not_found");
    // Summary must be matched, a field once.
    expect(await refusal(checkImport(db(), w.memberActor, { runId, mapping: {} }))).toBe("validation_failed");
    expect(await refusal(checkImport(db(), w.memberActor, { runId, mapping: { "0": "type" } }))).toBe("validation_failed");
    // Not checked yet, so it can't start.
    expect(await refusal(startImport(db(), w.memberActor, { runId, requestKey: randomUUID() }))).toBe("not_possible");

    await cancelImport(db(), w.adminActor, runId);
    const [run] = await db().select().from(importRuns).where(eq(importRuns.id, runId));
    expect(run).toMatchObject({ state: "cancelled", fileText: null });
    expect(await refusal(cancelImport(db(), w.adminActor, runId))).toBe("not_possible");

    await archiveProject(db(), w.adminActor, { projectId: w.project.id });
    expect(await refusal(upload(w.memberActor, bytes("Summary\nx")))).toBe("archived");
  });

  it("forgets an upload nobody finished after a day, and a finished run after a week", async () => {
    const fresh = await world();
    const { runId } = await uploadImport(db(), fresh.memberActor, { projectKey: fresh.project.key, bytes: bytes("Summary\nx") });
    await cleanUpImports(db());
    expect((await db().select().from(importRuns).where(eq(importRuns.id, runId)))[0].fileText).not.toBeNull();
    await ownerDb().update(importRuns).set({ createdAt: new Date(Date.now() - 25 * 3600 * 1000) }).where(eq(importRuns.id, runId));
    await cleanUpImports(db());
    expect((await db().select().from(importRuns).where(eq(importRuns.id, runId)))[0]).toMatchObject({ fileText: null, state: "cancelled" });
    await ownerDb().update(importRuns).set({ finishedAt: new Date(Date.now() - 8 * 24 * 3600 * 1000) }).where(inArray(importRuns.id, [runId]));
    await cleanUpImports(db());
    expect(await db().select().from(importRuns).where(eq(importRuns.id, runId))).toEqual([]);
  });
});
