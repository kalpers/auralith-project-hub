import { and, asc, count, desc, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import { z } from "zod";

import type { Database } from "@/db";
import {
  backgroundJobs,
  customFields,
  importRunItems,
  importRunProblems,
  importRuns,
  priorities,
  projectComponents,
  projectItemTypeFields,
  projectVersions,
  users,
  workflows,
  workflowStatuses,
} from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import { runIdempotent } from "@/infrastructure/idempotency/run-idempotent";
import { defineJobKind } from "@/infrastructure/jobs/job-definitions";
import { cancelJob, queueJob } from "@/infrastructure/jobs/queue-job";
import { withSavepoint, withTransaction, type Transaction } from "@/infrastructure/transactions/with-transaction";
import { writeAuditEvent } from "@/modules/auditing/write-audit-event";
import { createFormFields } from "@/modules/fields/field-values";
import { parseFieldValue, type FieldType } from "@/modules/fields/field-rules";
import { CSV_BOM, csvLine, CsvError, parseCsv } from "@/modules/import-export/csv";
import {
  guessField,
  IMPORT_BATCH,
  IMPORT_FIELD_LABELS,
  IMPORT_FIELDS,
  IMPORT_MAX_BYTES,
  IMPORT_MAX_CELL,
  IMPORT_MAX_COLUMNS,
  IMPORT_MAX_ROWS,
  IMPORT_PROBLEMS_SHOWN,
  IMPORT_RESULT_DAYS,
  IMPORT_UPLOAD_HOURS,
  parseParentCell,
  PROBLEM_MESSAGES,
  splitList,
  textToDocument,
  type ImportMapping,
  type ProblemCode,
} from "@/modules/import-export/import-rules";
import { requireUser, type Actor } from "@/modules/permissions/authorize";
import { requireItemPermission } from "@/modules/permissions/item-access";
import { getProjectPermissions, requireProjectPermission } from "@/modules/permissions/project-access";
import { parseRichText } from "@/modules/work-items/content";
import {
  datesInOrder,
  normalizeDueDate,
  normalizeEstimate,
  normalizeLabels,
  normalizeSummary,
} from "@/modules/work-items/item-rules";
import { createItemIn, enabledTypes } from "@/modules/work-items/work-items";
import { startableStatuses } from "@/modules/workflows/workflows";

export const IMPORT_JOB = "imports.run";

const input = z.strictObject({ runId: z.uuid(), mode: z.enum(["check", "run"]) });
const cursor = z.strictObject({
  next: z.number().int().nonnegative(),
  ok: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
});
const result = z.strictObject({ ok: z.number().int().nonnegative(), failed: z.number().int().nonnegative() });

const LIMITS = { maxRows: IMPORT_MAX_ROWS + 1, maxColumns: IMPORT_MAX_COLUMNS, maxCellLength: IMPORT_MAX_CELL };

type Problem = { column: number | null; code: ProblemCode };
type RowOutcome = { ok: true; itemId: string | null } | { ok: false; problems: Problem[] };

/** Thrown inside a row's savepoint to roll it back: a check makes the row, judges it and undoes it (D14). */
class RowRollback extends Error {
  constructor(readonly outcome: RowOutcome) {
    super("row rolled back");
  }
}

const lower = (text: string) => text.trim().toLowerCase();

/** What the lists of a project hold, as names, read once per batch (D11). */
async function loadLookups(tx: Transaction, organizationId: string, projectId: string) {
  const types = await enabledTypes(tx, projectId);
  const priorityRows = await tx
    .select({ id: priorities.id, name: priorities.name, rank: priorities.rank, isDefault: priorities.isDefault })
    .from(priorities)
    .where(and(eq(priorities.organizationId, organizationId), isNull(priorities.archivedAt)))
    .orderBy(asc(priorities.rank));
  const statuses = await tx
    .select({ id: workflowStatuses.id, name: workflowStatuses.name })
    .from(workflowStatuses)
    .innerJoin(workflows, eq(workflows.id, workflowStatuses.workflowId))
    .where(and(eq(workflows.projectId, projectId), isNull(workflowStatuses.removedAt)));
  const startable = await startableStatuses(tx, projectId);
  const components = await tx
    .select({ id: projectComponents.id, name: projectComponents.name })
    .from(projectComponents)
    .where(and(eq(projectComponents.projectId, projectId), isNull(projectComponents.deletedAt)));
  const versions = await tx
    .select({ id: projectVersions.id, name: projectVersions.name })
    .from(projectVersions)
    .where(and(eq(projectVersions.projectId, projectId), isNull(projectVersions.deletedAt)));
  const byName = <T extends { id: string; name: string }>(rows: T[]) => new Map(rows.map((row) => [lower(row.name), row]));
  const fieldCache = new Map<string, Awaited<ReturnType<typeof createFormFields>>[string]>();
  const people = new Map<string, string>();
  const standard = types.find((type) => type.level === "standard");
  const middle = priorityRows[Math.floor(priorityRows.length / 2)];
  return {
    types: new Map(types.map((type) => [lower(type.name), type])),
    defaultType: standard ?? null,
    priorities: byName(priorityRows),
    defaultPriority: priorityRows.find((row) => row.isDefault) ?? middle ?? null,
    statuses: byName(statuses),
    initialStatusId: startable.find((status) => status.isInitial)?.id ?? null,
    startable: new Set(startable.map((status) => status.id)),
    components: byName(components),
    versions: byName(versions),
    async fieldsFor(typeId: string) {
      let fields = fieldCache.get(typeId);
      if (!fields) {
        fields = (await createFormFields(tx, projectId, [typeId]))[typeId] ?? [];
        fieldCache.set(typeId, fields);
      }
      return fields;
    },
    /** Someone active, by email or by exact name (D11), or "none" or "ambiguous". Cached by what was typed. */
    async person(text: string): Promise<string> {
      const key = lower(text);
      const known = people.get(key);
      if (known) return known;
      const rows = await tx
        .select({ id: users.id })
        .from(users)
        .where(
          and(
            eq(users.organizationId, organizationId),
            eq(users.status, "active"),
            key.includes("@") ? sql`lower(${users.email}) = ${key}` : sql`lower(${users.name}) = ${key}`,
          ),
        )
        .limit(2);
      const found = rows.length === 0 ? "none" : rows.length > 1 ? "ambiguous" : rows[0].id;
      people.set(key, found);
      return found;
    },
  };
}
type Lookups = Awaited<ReturnType<typeof loadLookups>>;

const YES = new Set(["yes", "y", "true", "1", "x"]);

/** A cell as the value the create command takes for a custom field, or undefined when it can't be one (D10). */
async function fieldInput(
  type: FieldType,
  text: string,
  options: { id: string; name: string }[],
  lookups: Lookups,
): Promise<unknown> {
  switch (type) {
    case "long-text":
      return textToDocument(text);
    case "checkbox":
      return YES.has(lower(text));
    case "single-choice":
      return options.find((option) => lower(option.name) === lower(text))?.id;
    case "multiple-choice": {
      const ids = splitList(text).map((name) => options.find((option) => lower(option.name) === lower(name))?.id);
      return ids.some((id) => id === undefined) ? undefined : ids;
    }
    case "person": {
      const found = await lookups.person(text);
      return found === "none" || found === "ambiguous" ? undefined : found;
    }
    case "people": {
      const ids: string[] = [];
      for (const name of splitList(text)) {
        const found = await lookups.person(name);
        if (found === "none" || found === "ambiguous") return undefined;
        ids.push(found);
      }
      return ids;
    }
    default:
      return text;
  }
}

type RowContext = {
  runId: string;
  projectId: string;
  mode: "check" | "run";
  lookups: Lookups;
  mapping: ImportMapping;
  /** Rows already known to have a problem, so a child of one fails too. */
  badRows: Set<number>;
};

/**
 * One row judged and, unless it is only being checked, made through the create command, so every
 * rule of typing an item in applies (D15). Returns what is wrong with it, by code and column.
 */
async function processRow(
  tx: Transaction,
  actor: Actor,
  context: RowContext,
  rowNumber: number,
  cells: string[],
): Promise<RowOutcome> {
  const { lookups, mapping } = context;
  const problems: Problem[] = [];
  const columnOf = new Map<string, number>();
  for (const [column, target] of Object.entries(mapping)) columnOf.set(target, Number(column));
  const cell = (target: string): { text: string; column: number } | null => {
    const column = columnOf.get(target);
    if (column === undefined) return null;
    const text = (cells[column] ?? "").trim();
    return text === "" ? null : { text, column };
  };
  const fail = (column: number | null, code: ProblemCode) => problems.push({ column, code });

  const summaryCell = cell("summary");
  const summary = summaryCell ? normalizeSummary(summaryCell.text) : null;
  if (!summary) fail(columnOf.get("summary") ?? null, "missing-summary");

  const typeCell = cell("type");
  const type = typeCell ? lookups.types.get(lower(typeCell.text)) : lookups.defaultType;
  if (!type) fail(typeCell?.column ?? null, "unknown-type");

  const priorityCell = cell("priority");
  const priority = priorityCell ? lookups.priorities.get(lower(priorityCell.text)) : lookups.defaultPriority;
  if (!priority) fail(priorityCell?.column ?? null, "unknown-priority");

  let startStatusId: string | undefined;
  const statusCell = cell("status");
  if (statusCell) {
    const status = lookups.statuses.get(lower(statusCell.text));
    if (!status) fail(statusCell.column, "unknown-status");
    else if (!lookups.startable.has(status.id)) fail(statusCell.column, "status-not-allowed");
    else if (status.id !== lookups.initialStatusId) startStatusId = status.id;
  }

  let assigneeUserId: string | null = null;
  const assigneeCell = cell("assignee");
  if (assigneeCell) {
    const found = await lookups.person(assigneeCell.text);
    if (found === "none") fail(assigneeCell.column, "unknown-person");
    else if (found === "ambiguous") fail(assigneeCell.column, "ambiguous-person");
    else assigneeUserId = found;
  }

  let labels: string[] = [];
  const labelsCell = cell("labels");
  if (labelsCell) {
    const normalized = normalizeLabels(splitList(labelsCell.text, /[;,]/));
    if (!normalized) fail(labelsCell.column, "bad-labels");
    else labels = normalized;
  }

  const day = (target: string): string | null => {
    const found = cell(target);
    if (!found) return null;
    const value = normalizeDueDate(found.text);
    if (!value) fail(found.column, "bad-date");
    return value;
  };
  const dueDate = day("due");
  const startDate = day("start");
  if (dueDate && startDate && !datesInOrder(startDate, dueDate)) fail(columnOf.get("start") ?? null, "dates-out-of-order");

  let estimate: number | null = null;
  const estimateCell = cell("estimate");
  if (estimateCell) {
    const value = normalizeEstimate(estimateCell.text);
    if (value === undefined) fail(estimateCell.column, "bad-estimate");
    else estimate = value;
  }

  let description: ReturnType<typeof textToDocument> | null = null;
  const descriptionCell = cell("description");
  if (descriptionCell) {
    description = textToDocument(descriptionCell.text);
    try {
      if (!parseRichText(description)) throw new Error("empty");
    } catch {
      fail(descriptionCell.column, "bad-description");
      description = null;
    }
  }

  const named = (target: "components" | "fix versions", list: Map<string, { id: string }>, code: ProblemCode): string[] => {
    const found = cell(target);
    if (!found) return [];
    const ids: string[] = [];
    for (const name of splitList(found.text)) {
      const entry = list.get(lower(name));
      if (!entry) fail(found.column, code);
      else ids.push(entry.id);
    }
    return ids;
  };
  const components = named("components", lookups.components, "unknown-component");
  const fixVersions = named("fix versions", lookups.versions, "unknown-version");

  // Custom fields of the row's type (7.5): one the type doesn't use may only be empty.
  const fields: Record<string, unknown> = {};
  if (type) {
    const active = await lookups.fieldsFor(type.id);
    for (const [column, target] of Object.entries(mapping)) {
      if (!target.startsWith("field:")) continue;
      const text = (cells[Number(column)] ?? "").trim();
      if (text === "") continue;
      const field = active.find((candidate) => candidate.id === target.slice(6));
      if (!field) {
        fail(Number(column), "bad-field");
        continue;
      }
      const value = await fieldInput(field.type, text, field.options, lookups);
      if (value === undefined || parseFieldValue(field.type, value) === undefined) fail(Number(column), "bad-field");
      else fields[field.id] = value;
    }
  }

  // The parent: an item key, or the item an earlier row became (D13).
  let parentId: string | null = null;
  let parentPending = false;
  const parentCell = cell("parent");
  if (parentCell) {
    const parsed = parseParentCell(parentCell.text);
    if (!parsed) fail(parentCell.column, "bad-parent");
    else if (parsed.kind === "row") {
      if (parsed.row >= rowNumber || context.badRows.has(parsed.row)) fail(parentCell.column, "bad-parent");
      else if (context.mode === "check") parentPending = true;
      else {
        const [made] = await tx
          .select({ itemId: importRunItems.itemId })
          .from(importRunItems)
          .where(and(eq(importRunItems.runId, context.runId), eq(importRunItems.rowNumber, parsed.row)));
        if (made) parentId = made.itemId;
        else fail(parentCell.column, "bad-parent");
      }
    } else {
      const dash = parsed.key.lastIndexOf("-");
      try {
        const found = await requireItemPermission(
          tx,
          actor,
          { projectKey: parsed.key.slice(0, dash), number: Number(parsed.key.slice(dash + 1)) },
          "project.browse",
        );
        parentId = found.item.id;
      } catch (error) {
        if (!(error instanceof AppError) || error.code !== "not_found") throw error;
        fail(parentCell.column, "bad-parent");
      }
    }
  }

  if (problems.length > 0 || !summary || !type || !priority) return { ok: false, problems };
  // A check can't make the child of a row it undid; everything else about it was judged above.
  if (parentPending) return { ok: true, itemId: null };

  try {
    const created = await createItemIn(tx, actor, {
      projectId: context.projectId,
      itemTypeId: type.id,
      summary,
      description,
      priorityId: priority.id,
      assigneeUserId,
      labels,
      dueDate,
      startDate,
      parentId,
      restriction: null,
      estimate,
      fields,
      components,
      fixVersions,
      ...(startStatusId ? { startStatusId } : {}),
      quiet: true,
      requestKey: `import-${context.runId}-${rowNumber}`,
    });
    return { ok: true, itemId: created.itemId };
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    const code: ProblemCode =
      error.code === "not_found" && parentCell
        ? "bad-parent"
        : error.code === "forbidden" || error.code === "archived" || error.code === "unauthenticated"
          ? "no-access"
          : "rejected";
    return { ok: false, problems: [{ column: code === "bad-parent" ? (parentCell?.column ?? null) : null, code }] };
  }
}

/** A job acts for the person who started it, who must still be active with their permissions (D15). */
function jobActor(userId: string): Actor {
  return { userId, sessionId: "import-job", requestId: crypto.randomUUID(), viaJob: true };
}

/** The failed rows with what was wrong, as CSV, for fixing and importing again (D19). */
function failedRowsCsv(header: string[], rows: string[][], problems: Map<number, ProblemCode[]>): string {
  const lines = [csvLine([...header, "Problem"], false)];
  for (const [rowNumber, codes] of problems) {
    const original = rows[rowNumber - 1] ?? [];
    lines.push(
      csvLine([...header.map((_, index) => original[index] ?? ""), codes.map((code) => PROBLEM_MESSAGES[code]).join(" ")]),
    );
  }
  return CSV_BOM + lines.join("");
}

const importJob = defineJobKind({
  input,
  cursor,
  result,
  step: async ({ tx, organizationId, requestedByUserId, input: job, cursor: done }) => {
    const [run] = await tx
      .select()
      .from(importRuns)
      .where(and(eq(importRuns.id, job.runId), eq(importRuns.organizationId, organizationId)))
      .for("update");
    const expected = job.mode === "check" ? "checking" : "running";
    const earlier = { ok: done?.ok ?? 0, failed: done?.failed ?? 0 };
    // Cancelled, expired or gone meanwhile: nothing more to do.
    if (!run || run.state !== expected || run.fileText === null || run.mapping === null || !requestedByUserId) {
      if (run && run.state === expected) {
        await tx
          .update(importRuns)
          .set({ state: "failed", fileText: null, finishedAt: sql`now()`, updatedAt: sql`now()` })
          .where(eq(importRuns.id, run.id));
      }
      return { processed: 0, done: true, result: earlier };
    }
    const data = parseCsv(run.fileText, LIMITS).slice(1);
    const start = done?.next ?? 0;
    if (!done) {
      await tx.delete(importRunProblems).where(eq(importRunProblems.runId, run.id));
      if (job.mode === "run") await tx.delete(importRunItems).where(eq(importRunItems.runId, run.id));
    }
    const actor = jobActor(requestedByUserId);
    const lookups = await loadLookups(tx, organizationId, run.projectId);
    const known = await tx
      .select({ row: importRunProblems.rowNumber })
      .from(importRunProblems)
      .where(eq(importRunProblems.runId, run.id));
    const badRows = new Set(known.map((problem) => problem.row));
    const context: RowContext = { runId: run.id, projectId: run.projectId, mode: job.mode, lookups, mapping: run.mapping, badRows };
    let ok = 0;
    let failed = 0;
    const found: { rowNumber: number; columnIndex: number | null; code: ProblemCode }[] = [];
    const end = Math.min(start + IMPORT_BATCH, data.length);
    for (let index = start; index < end; index += 1) {
      const rowNumber = index + 1;
      let outcome: RowOutcome;
      try {
        outcome = await withSavepoint(tx, async (savepoint) => {
          const made = await processRow(savepoint, actor, context, rowNumber, data[index]);
          // A row with a problem, and every row of a check, is undone.
          if (!made.ok || job.mode === "check") throw new RowRollback(made);
          if (made.itemId) {
            await savepoint.insert(importRunItems).values({ runId: run.id, rowNumber, itemId: made.itemId }).onConflictDoNothing();
          }
          return made;
        });
      } catch (error) {
        if (!(error instanceof RowRollback)) throw error;
        outcome = error.outcome;
      }
      if (outcome.ok) ok += 1;
      else {
        failed += 1;
        badRows.add(rowNumber);
        for (const problem of outcome.problems) found.push({ rowNumber, columnIndex: problem.column, code: problem.code });
      }
    }
    if (found.length > 0) {
      await tx.insert(importRunProblems).values(found.map((problem) => ({ runId: run.id, ...problem })));
    }
    const totals = { ok: earlier.ok + ok, failed: earlier.failed + failed };
    if (end < data.length) {
      return { processed: ok, skipped: failed, done: false, cursor: { next: end, ...totals } };
    }

    // The last batch: the outcome of the check or of the run.
    if (job.mode === "check") {
      await tx
        .update(importRuns)
        .set({ state: "checked", checkedOk: totals.ok, checkedFailed: totals.failed, updatedAt: sql`now()` })
        .where(eq(importRuns.id, run.id));
    } else {
      const all = await tx
        .select({ row: importRunProblems.rowNumber, code: importRunProblems.code })
        .from(importRunProblems)
        .where(eq(importRunProblems.runId, run.id))
        .orderBy(asc(importRunProblems.rowNumber));
      const byRow = new Map<number, ProblemCode[]>();
      for (const problem of all) byRow.set(problem.row, [...(byRow.get(problem.row) ?? []), problem.code as ProblemCode]);
      await tx
        .update(importRuns)
        .set({
          state: "done",
          created: totals.ok,
          failed: totals.failed,
          fileText: null,
          failedCsv: byRow.size > 0 ? failedRowsCsv(run.header, data, byRow) : null,
          finishedAt: sql`now()`,
          updatedAt: sql`now()`,
        })
        .where(eq(importRuns.id, run.id));
      await writeAuditEvent(tx, {
        organizationId,
        actor: { type: "user", userId: requestedByUserId },
        event: "imports.completed",
        target: { type: "import", id: run.id },
        details: { projectId: run.projectId, created: totals.ok, failed: totals.failed },
      });
    }
    return { processed: ok, skipped: failed, done: true, result: totals };
  },
});

export const importJobKinds = { [IMPORT_JOB]: importJob };

type Loaded = {
  user: Awaited<ReturnType<typeof requireUser>>;
  run: typeof importRuns.$inferSelect;
  projectKey: string;
  mayAdminister: boolean;
};

/**
 * A run for its starter or a project administrator who can still browse the project. Anyone else,
 * and a missing run, get the same not found.
 */
async function loadRun(tx: Transaction, actor: Actor | null, runId: string, options: { lock?: boolean } = {}): Promise<Loaded> {
  const user = await requireUser(tx, actor);
  const query = tx
    .select()
    .from(importRuns)
    .where(and(eq(importRuns.id, runId), eq(importRuns.organizationId, user.organizationId)))
    .$dynamic();
  const [run] = options.lock ? await query.for("update") : await query;
  if (!run) throw new AppError("not_found");
  const { project } = await requireProjectPermission(tx, actor, { id: run.projectId }, "project.browse");
  const mayAdminister = (await getProjectPermissions(tx, user.id, run.projectId)).has("project.administer");
  if (run.startedByUserId !== user.id && !mayAdminister) throw new AppError("not_found");
  return { user, run, projectKey: project.key, mayAdminister };
}

/** Reads an upload (17.2, Phase 19 C6, D8, D17). A bad file is refused and nothing is kept. */
export async function uploadImport(
  database: Database,
  actor: Actor | null,
  request: { projectKey: string; bytes: Uint8Array },
): Promise<{ runId: string }> {
  if (request.bytes.byteLength > IMPORT_MAX_BYTES) throw new AppError("too_large");
  return withTransaction(database, async (tx) => {
    // Permission first, so a person who may not import learns nothing about their file.
    const { user, project } = await requireProjectPermission(tx, actor, { key: request.projectKey }, "items.create", {
      lock: true,
    });
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(request.bytes);
    } catch {
      throw new AppError("validation_failed");
    }
    if (text.includes("\0")) throw new AppError("validation_failed");
    let rows: string[][];
    try {
      rows = parseCsv(text, LIMITS);
    } catch (error) {
      if (error instanceof CsvError) throw new AppError("validation_failed", { cause: error });
      throw error;
    }
    if (rows.length < 2 || rows.length - 1 > IMPORT_MAX_ROWS) throw new AppError("validation_failed");
    const header = rows[0].map((name) => name.trim());
    if (header.every((name) => name === "")) throw new AppError("validation_failed");

    const [busy] = await tx
      .select({ id: importRuns.id })
      .from(importRuns)
      .where(and(eq(importRuns.projectId, project.id), inArray(importRuns.state, ["checking", "running"])))
      .limit(1);
    if (busy) throw new AppError("not_possible");
    // A first guess from the header, which the person then confirms (D9).
    const mapping: ImportMapping = {};
    const used = new Set<string>();
    header.forEach((name, index) => {
      const guess = guessField(name);
      if (guess && !used.has(guess)) {
        used.add(guess);
        mapping[String(index)] = guess;
      }
    });
    const [run] = await tx
      .insert(importRuns)
      .values({
        organizationId: user.organizationId,
        projectId: project.id,
        startedByUserId: user.id,
        header,
        rowCount: rows.length - 1,
        mapping,
        fileText: text,
      })
      .returning({ id: importRuns.id });
    return { runId: run.id };
  });
}

/** What a column can fill in this project: the standard fields and its active custom fields (D10). */
async function mappingTargets(tx: Transaction, projectId: string) {
  const custom = await tx
    .selectDistinct({ id: customFields.id, name: customFields.name })
    .from(projectItemTypeFields)
    .innerJoin(customFields, eq(customFields.id, projectItemTypeFields.fieldId))
    .where(and(eq(projectItemTypeFields.projectId, projectId), isNull(customFields.retiredAt)))
    .orderBy(asc(customFields.name));
  return [
    ...IMPORT_FIELDS.map((field) => ({ id: field as string, label: IMPORT_FIELD_LABELS[field] })),
    ...custom.map((field) => ({ id: `field:${field.id}`, label: field.name })),
  ];
}

export type ImportView = Awaited<ReturnType<typeof getImport>>;

/** An import for its page: state, mapping choices, a preview of the first rows, problems and progress. */
export async function getImport(database: Database, actor: Actor | null, runId: string) {
  return withTransaction(database, async (tx) => {
    const { run, projectKey, mayAdminister, user } = await loadRun(tx, actor, runId);
    const mayCreate = (await getProjectPermissions(tx, user.id, run.projectId)).has("items.create");
    const problemRows = await tx
      .select({ row: importRunProblems.rowNumber, column: importRunProblems.columnIndex, code: importRunProblems.code })
      .from(importRunProblems)
      .where(eq(importRunProblems.runId, run.id))
      .orderBy(asc(importRunProblems.rowNumber), asc(importRunProblems.columnIndex))
      .limit(IMPORT_PROBLEMS_SHOWN);
    const [{ problemCount }] = await tx
      .select({ problemCount: count() })
      .from(importRunProblems)
      .where(eq(importRunProblems.runId, run.id));
    const [job] = run.jobId
      ? await tx
          .select({
            status: backgroundJobs.status,
            processed: backgroundJobs.processedCount,
            skipped: backgroundJobs.skippedCount,
            total: backgroundJobs.totalCount,
          })
          .from(backgroundJobs)
          .where(eq(backgroundJobs.id, run.jobId))
      : [];
    let preview: string[][] = [];
    if (run.fileText && (run.state === "uploaded" || run.state === "checked")) {
      preview = parseCsv(run.fileText, LIMITS).slice(1, 6);
    }
    return {
      id: run.id,
      projectKey,
      state: run.state,
      header: run.header,
      rowCount: run.rowCount,
      mapping: run.mapping ?? {},
      targets: await mappingTargets(tx, run.projectId),
      preview,
      problems: problemRows.map((problem) => ({
        row: problem.row,
        columnName: problem.column === null ? null : (run.header[problem.column] ?? null),
        message: PROBLEM_MESSAGES[problem.code as ProblemCode] ?? "The row can't be imported.",
      })),
      problemCount,
      checked: run.checkedOk === null ? null : { ok: run.checkedOk, failed: run.checkedFailed ?? 0 },
      created: run.created,
      failed: run.failed,
      progress: job ? { status: job.status, done: job.processed + job.skipped, total: job.total ?? run.rowCount } : null,
      hasFailedFile: run.failedCsv !== null,
      mayAct: run.startedByUserId === user.id && mayCreate,
      mayCancel:
        (run.startedByUserId === user.id || mayAdminister) && ["uploaded", "checking", "checked", "running"].includes(run.state),
    };
  });
}

/** Recent imports into a project, for their starter or, for administrators, everyone's (D8). */
export async function listImports(database: Database, actor: Actor | null, projectKey: string) {
  return withTransaction(database, async (tx) => {
    const { user, project, permissions } = await requireProjectPermission(tx, actor, { key: projectKey }, "items.create", {
      allowArchived: true,
    });
    const own = permissions.has("project.administer") ? undefined : eq(importRuns.startedByUserId, user.id);
    const rows = await tx
      .select({
        id: importRuns.id,
        state: importRuns.state,
        rowCount: importRuns.rowCount,
        created: importRuns.created,
        failed: importRuns.failed,
        createdAt: importRuns.createdAt,
      })
      .from(importRuns)
      .where(and(eq(importRuns.projectId, project.id), own))
      .orderBy(desc(importRuns.createdAt))
      .limit(10);
    return { project: { id: project.id, key: project.key, name: project.name, archived: project.archivedAt !== null }, runs: rows };
  });
}

const mappingInput = z.record(z.string().regex(/^\d{1,3}$/), z.string().max(60));

/**
 * Saves how columns map to fields and starts the check (the dry run, D14), which makes every row
 * through the create command and undoes it. Summary must be mapped, and a field is filled by one
 * column at most.
 */
export async function checkImport(
  database: Database,
  actor: Actor | null,
  request: { runId: string; mapping: unknown },
): Promise<void> {
  const mapping = mappingInput.parse(request.mapping);
  return withTransaction(database, async (tx) => {
    const { run, user } = await loadRun(tx, actor, request.runId, { lock: true });
    if (run.startedByUserId !== user.id) throw new AppError("not_found");
    await requireProjectPermission(tx, actor, { id: run.projectId }, "items.create");
    if (run.state !== "uploaded" && run.state !== "checked") throw new AppError("not_possible");
    const targets = new Set((await mappingTargets(tx, run.projectId)).map((target) => target.id));
    const chosen = Object.entries(mapping).filter(([, target]) => target !== "");
    const fields = chosen.map(([, target]) => target);
    if (
      !fields.includes("summary") ||
      new Set(fields).size !== fields.length ||
      chosen.some(([column, target]) => Number(column) >= run.header.length || !targets.has(target))
    ) {
      throw new AppError("validation_failed");
    }
    const jobId = await queueJob(tx, importJobKinds, {
      organizationId: user.organizationId,
      kind: IMPORT_JOB,
      input: { runId: run.id, mode: "check" },
      requestedByUserId: user.id,
      totalCount: run.rowCount,
    });
    await tx
      .update(importRuns)
      .set({
        state: "checking",
        mapping: Object.fromEntries(chosen),
        jobId,
        checkedOk: null,
        checkedFailed: null,
        updatedAt: sql`now()`,
      })
      .where(eq(importRuns.id, run.id));
  });
}

/** Starts the import of a checked file as a background job (D15). A repeat with the same key starts one. */
export async function startImport(
  database: Database,
  actor: Actor | null,
  request: { runId: string; requestKey: string },
): Promise<void> {
  await withTransaction(database, async (tx) => {
    const user = await requireUser(tx, actor);
    await runIdempotent(tx, {
      organizationId: user.organizationId,
      actorUserId: user.id,
      operation: "imports.start",
      key: request.requestKey,
      input: { runId: request.runId },
      authorize: async () => {
        const { run } = await loadRun(tx, actor, request.runId, { lock: true });
        if (run.startedByUserId !== user.id) throw new AppError("not_found");
        await requireProjectPermission(tx, actor, { id: run.projectId }, "items.create");
      },
      execute: async () => {
        const { run } = await loadRun(tx, actor, request.runId, { lock: true });
        // Only a file that was checked as it stands now.
        if (run.state !== "checked") throw new AppError("not_possible");
        const jobId = await queueJob(tx, importJobKinds, {
          organizationId: user.organizationId,
          kind: IMPORT_JOB,
          input: { runId: run.id, mode: "run" },
          requestedByUserId: user.id,
          totalCount: run.rowCount,
        });
        await tx.update(importRuns).set({ state: "running", jobId, updatedAt: sql`now()` }).where(eq(importRuns.id, run.id));
        await writeAuditEvent(tx, {
          organizationId: user.organizationId,
          actor: { type: "user", userId: user.id },
          event: "imports.started",
          target: { type: "import", id: run.id },
          details: { projectId: run.projectId, rows: run.rowCount },
          requestId: actor?.requestId,
        });
        return { runId: run.id };
      },
    });
  });
}

/** Cancels an import, by its starter or a project administrator. Items already made stay (D18). */
export async function cancelImport(database: Database, actor: Actor | null, runId: string): Promise<void> {
  await withTransaction(database, async (tx) => {
    const { run, user } = await loadRun(tx, actor, runId, { lock: true });
    if (!["uploaded", "checking", "checked", "running"].includes(run.state)) throw new AppError("not_possible");
    if (run.jobId) await cancelJob(tx, run.jobId);
    const [{ made }] = await tx.select({ made: count() }).from(importRunItems).where(eq(importRunItems.runId, run.id));
    await tx
      .update(importRuns)
      .set({ state: "cancelled", fileText: null, created: made, finishedAt: sql`now()`, updatedAt: sql`now()` })
      .where(eq(importRuns.id, run.id));
    await writeAuditEvent(tx, {
      organizationId: user.organizationId,
      actor: { type: "user", userId: user.id },
      event: "imports.cancelled",
      target: { type: "import", id: run.id },
      details: { projectId: run.projectId, created: made },
      requestId: actor?.requestId,
    });
  });
}

/** The rows that failed, with what was wrong, for the starter or a project administrator (D19). */
export async function getFailedRows(
  database: Database,
  actor: Actor | null,
  runId: string,
): Promise<{ csv: string; fileName: string }> {
  return withTransaction(database, async (tx) => {
    const { run, projectKey } = await loadRun(tx, actor, runId);
    if (run.failedCsv === null) throw new AppError("not_found");
    return { csv: run.failedCsv, fileName: `${projectKey}-import-failed-rows.csv` };
  });
}

/**
 * Clean-up (C6, D19): an upload nobody finished goes after a day, and a finished run, with its
 * failed rows, after a week.
 */
export async function cleanUpImports(database: Database): Promise<void> {
  await withTransaction(database, async (tx) => {
    // A job that gave up or was cancelled leaves its run unfinished: end it, so the project is free again.
    await tx
      .update(importRuns)
      .set({ state: "failed", fileText: null, finishedAt: sql`now()`, updatedAt: sql`now()` })
      .where(
        and(
          inArray(importRuns.state, ["checking", "running"]),
          sql`exists (select 1 from background_jobs j where j.id = ${importRuns.jobId} and j.status in ('failed', 'cancelled'))`,
        ),
      );
    await tx
      .update(importRuns)
      .set({ fileText: null, state: "cancelled", finishedAt: sql`now()`, updatedAt: sql`now()` })
      .where(
        and(
          sql`${importRuns.fileText} is not null`,
          inArray(importRuns.state, ["uploaded", "checked"]),
          lt(importRuns.createdAt, sql`now() - make_interval(hours => ${IMPORT_UPLOAD_HOURS})`),
        ),
      );
    await tx
      .delete(importRuns)
      .where(
        and(
          sql`${importRuns.finishedAt} is not null`,
          lt(importRuns.finishedAt, sql`now() - make_interval(days => ${IMPORT_RESULT_DAYS})`),
        ),
      );
  });
}
