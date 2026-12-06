import { and, desc, eq, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";

import type { Database } from "@/db";
import { itemWorkLogs, users, workItems } from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import type { JsonValue } from "@/infrastructure/idempotency/request-hash";
import { runIdempotent } from "@/infrastructure/idempotency/run-idempotent";
import { withTransaction, type Transaction } from "@/infrastructure/transactions/with-transaction";
import { writeAuditEvent } from "@/modules/auditing/write-audit-event";
import { requireUser, type Actor } from "@/modules/permissions/authorize";
import {
  requireItemPermission,
  type AuthorizedItem,
  type ItemRow,
} from "@/modules/permissions/item-access";
import type { EstimateUnit, ProjectPermission } from "@/modules/permissions/project-permissions";
import { writeHistory } from "@/modules/work-items/history";
import { touchItem } from "@/modules/work-items/touch-item";

import {
  MAX_MINUTES,
  mayCorrectLog,
  normalizeMinutes,
  normalizeWorkDate,
  normalizeWorkNote,
  originalEstimateOf,
  remainingAfterLog,
  timeSummary,
  type TimeSummary,
  type WorkLogKind,
} from "./time-rules";

// Time tracking on work items (9.5, Phase 12 C2, C4, D13 to D19). Rights come only from the item,
// through the permissions module. Work logs are append-only; notes never reach audit, logs, the
// outbox or history.

const minutes = z.number().int().min(1).max(MAX_MINUTES);
const remainingChoice = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("reduce") }),
  z.strictObject({ kind: z.literal("set"), minutes: z.number().int().min(0).max(MAX_MINUTES) }),
  z.strictObject({ kind: z.literal("leave") }),
]);

const logInput = z.strictObject({
  itemId: z.uuid(),
  workDate: z.string(),
  minutes,
  note: z.string(),
  remaining: remainingChoice,
  requestKey: z.string().min(1).max(200),
});

/** The time spent on an item: its current logs, replaced ones and removals left out (D16). */
export async function timeSpent(tx: Transaction, itemId: string): Promise<number> {
  const [{ spent }] = await tx
    .select({ spent: sql<number>`coalesce(sum(${itemWorkLogs.minutes}), 0)::int` })
    .from(itemWorkLogs)
    .where(
      and(
        eq(itemWorkLogs.itemId, itemId),
        sql`not exists (select 1 from ${itemWorkLogs} r where r.replaces_log_id = ${itemWorkLogs.id})`,
      ),
    );
  return spent;
}

/** An item's time summary and what the reader may change, for item reads that checked access (D19). */
export async function itemTime(
  tx: Transaction,
  item: ItemRow,
  unit: EstimateUnit,
  permissions: ReadonlySet<ProjectPermission>,
) {
  const original = originalEstimateOf(unit, item);
  const summary: TimeSummary = timeSummary(original, await timeSpent(tx, item.id), item.remainingMinutes);
  return {
    ...summary,
    storedRemaining: item.remainingMinutes,
    /** A points project's own original estimate (C2); an hours project edits its estimate instead. */
    ownOriginal: unit === "points" ? item.originalEstimateMinutes : null,
    unit,
    mayLog: permissions.has("items.log-work"),
    mayEditOriginal: unit === "points" && permissions.has("items.edit"),
  };
}

/** Changes the stored remaining time, with its history row. Says whether it changed. */
async function writeRemaining(
  tx: Transaction,
  item: ItemRow,
  userId: string,
  next: number | null,
): Promise<boolean> {
  if (next === item.remainingMinutes) return false;
  await tx.update(workItems).set({ remainingMinutes: next }).where(eq(workItems.id, item.id));
  await writeHistory(tx, item, userId, [{ field: "time-remaining", from: item.remainingMinutes, to: next }]);
  return true;
}

/**
 * Logs time on an item, for anyone with "log work" (9.5, D14, D17): a day, a duration and a note,
 * and what to do with the remaining time. The form's key makes a retry safe.
 */
export async function logWork(
  database: Database,
  actor: Actor | null,
  input: z.input<typeof logInput>,
): Promise<{ logId: string }> {
  const { requestKey, ...request } = logInput.parse(input);
  return withTransaction(database, async (tx) => {
    const user = await requireUser(tx, actor);
    let authorized: AuthorizedItem | undefined;
    return runIdempotent(tx, {
      organizationId: user.organizationId,
      actorUserId: user.id,
      operation: "time-tracking.log",
      key: requestKey,
      input: request as unknown as JsonValue,
      authorize: async () => {
        authorized = await requireItemPermission(tx, actor, { id: request.itemId }, "items.log-work", {
          lock: true,
        });
      },
      execute: async () => {
        const { item } = authorized!;
        const workDate = normalizeWorkDate(request.workDate);
        const note = normalizeWorkNote(request.note);
        if (!workDate || note === null) throw new AppError("validation_failed");
        const [log] = await tx
          .insert(itemWorkLogs)
          .values({
            organizationId: item.organizationId,
            projectId: item.projectId,
            itemId: item.id,
            kind: "log",
            userId: user.id,
            createdByUserId: user.id,
            workDate,
            minutes: request.minutes,
            note,
          })
          .returning({ id: itemWorkLogs.id });
        const changed = await writeRemaining(
          tx,
          item,
          user.id,
          remainingAfterLog(item.remainingMinutes, request.remaining, request.minutes),
        );
        await touchItem(tx, item, { version: changed });
        return { logId: log.id };
      },
    });
  });
}

const correctInput = z.strictObject({
  logId: z.uuid(),
  /** Null removes the log (D15); otherwise its new values. */
  replacement: z
    .strictObject({ workDate: z.string(), minutes, note: z.string() })
    .nullable(),
});

/**
 * Corrects or removes a log (C4, D15): a new row replaces it, and the original stays. For the
 * person whose log it is while they may log work, or a project admin, which is audited. A log is
 * replaced once; its replacement can be corrected again. The remaining time doesn't change.
 */
export async function correctWorkLog(
  database: Database,
  actor: Actor | null,
  input: z.input<typeof correctInput>,
): Promise<{ logId: string }> {
  const { logId, replacement } = correctInput.parse(input);
  return withTransaction(database, async (tx) => {
    const user = await requireUser(tx, actor);
    const [found] = await tx
      .select({ itemId: itemWorkLogs.itemId })
      .from(itemWorkLogs)
      .where(and(eq(itemWorkLogs.id, logId), eq(itemWorkLogs.organizationId, user.organizationId)));
    if (!found) throw new AppError("not_found");
    const { item, project, permissions } = await requireItemPermission(
      tx,
      actor,
      { id: found.itemId },
      "project.browse",
      { lock: true },
    );
    const [log] = await tx
      .select()
      .from(itemWorkLogs)
      .where(
        and(
          eq(itemWorkLogs.id, logId),
          eq(itemWorkLogs.itemId, item.id),
          sql`not exists (select 1 from ${itemWorkLogs} r where r.replaces_log_id = ${itemWorkLogs.id})`,
        ),
      );
    // Already replaced or removed: nothing to correct.
    if (!log || log.kind === "removal") throw new AppError("not_found");
    if (!mayCorrectLog(permissions, user.id, log.userId)) throw new AppError("forbidden");
    const values = replacement
      ? {
          workDate: normalizeWorkDate(replacement.workDate),
          minutes: replacement.minutes,
          note: normalizeWorkNote(replacement.note),
        }
      : { workDate: null, minutes: null, note: "" };
    if (replacement && (!values.workDate || values.note === null)) throw new AppError("validation_failed");
    const [row] = await tx
      .insert(itemWorkLogs)
      .values({
        organizationId: item.organizationId,
        projectId: item.projectId,
        itemId: item.id,
        kind: replacement ? "correction" : "removal",
        replacesLogId: log.id,
        userId: log.userId,
        createdByUserId: user.id,
        workDate: values.workDate,
        minutes: values.minutes,
        note: values.note ?? "",
      })
      .onConflictDoNothing()
      .returning({ id: itemWorkLogs.id });
    if (!row) throw new AppError("conflict");
    if (log.userId !== user.id) {
      await writeAuditEvent(tx, {
        organizationId: item.organizationId,
        event: "time-tracking.log-corrected-by-admin",
        actor: { type: "user", userId: user.id },
        target: { type: "work_log", id: log.id },
        details: { itemId: item.id, loggedByUserId: log.userId, removed: replacement === null },
        sbuId: project.sbuId,
        requestId: actor?.requestId,
      });
    }
    await touchItem(tx, item);
    return { logId: row.id };
  });
}

export type TimeFieldResult = { outcome: "saved" } | { outcome: "conflict"; current: number | null };

/**
 * Sets the remaining time, or empties it so it reads as estimate less time spent (D17), for anyone
 * with "log work". The value the screen showed must still be the stored one (2.9).
 */
export async function setRemainingTime(
  database: Database,
  actor: Actor | null,
  input: { itemId: string; shown: number | null; minutes: number | null },
): Promise<TimeFieldResult> {
  return withTransaction(database, async (tx) => {
    const { user, item } = await requireItemPermission(tx, actor, { id: input.itemId }, "items.log-work", {
      lock: true,
    });
    if (item.remainingMinutes !== input.shown) return { outcome: "conflict", current: item.remainingMinutes };
    const next = normalizeMinutes(input.minutes);
    if (next === undefined) throw new AppError("validation_failed");
    if (await writeRemaining(tx, item, user.id, next)) await touchItem(tx, item, { version: true });
    return { outcome: "saved" };
  });
}

/**
 * Sets a points project's original estimate in time (C2, D18), for anyone who may edit the item. An
 * hours project's original estimate is its estimate field, so this is refused there.
 */
export async function setOriginalEstimate(
  database: Database,
  actor: Actor | null,
  input: { itemId: string; shown: number | null; minutes: number | null },
): Promise<TimeFieldResult> {
  return withTransaction(database, async (tx) => {
    const { user, item, project } = await requireItemPermission(tx, actor, { id: input.itemId }, "items.edit", {
      lock: true,
    });
    if (project.estimateUnit !== "points") throw new AppError("validation_failed");
    if (item.originalEstimateMinutes !== input.shown) {
      return { outcome: "conflict", current: item.originalEstimateMinutes };
    }
    const next = normalizeMinutes(input.minutes);
    if (next === undefined) throw new AppError("validation_failed");
    if (next === item.originalEstimateMinutes) return { outcome: "saved" };
    await tx.update(workItems).set({ originalEstimateMinutes: next }).where(eq(workItems.id, item.id));
    await writeHistory(tx, item, user.id, [
      { field: "original-estimate", from: item.originalEstimateMinutes, to: next },
    ]);
    await touchItem(tx, item, { version: true });
    return { outcome: "saved" };
  });
}

export type ShownWorkLog = {
  id: string;
  kind: WorkLogKind;
  /** The log this one replaces, for a correction or removal. */
  replacesLogId: string | null;
  person: { id: string; name: string };
  /** Who wrote it, when someone else corrected the person's log. */
  writtenBy: { id: string; name: string } | null;
  workDate: string | null;
  minutes: number | null;
  note: string;
  createdAt: Date;
  /** Replaced by a later correction or removal (C4). */
  replacedBy: { kind: WorkLogKind; at: Date; name: string } | null;
  mayCorrect: boolean;
};

const person = alias(users, "person");
const writer = alias(users, "writer");

/** An item's work logs, newest first, for anyone who can view it (D10, D14). */
export async function listWorkLogs(database: Database, actor: Actor | null, itemId: string): Promise<ShownWorkLog[]> {
  return withTransaction(database, async (tx) => {
    const reader = await requireItemPermission(tx, actor, { id: itemId }, "project.browse");
    return readWorkLogs(tx, reader);
  });
}

const MAX_LOGS_SHOWN = 1000;

/** The logs, for a read that has already checked the reader may view the item. */
export async function readWorkLogs(
  tx: Transaction,
  reader: Pick<AuthorizedItem, "user" | "item" | "permissions">,
): Promise<ShownWorkLog[]> {
  const { user, item, permissions } = reader;
  const rows = await tx
    .select({
      id: itemWorkLogs.id,
      kind: itemWorkLogs.kind,
      replacesLogId: itemWorkLogs.replacesLogId,
      userId: itemWorkLogs.userId,
      personName: person.name,
      createdByUserId: itemWorkLogs.createdByUserId,
      writerName: writer.name,
      workDate: itemWorkLogs.workDate,
      minutes: itemWorkLogs.minutes,
      note: itemWorkLogs.note,
      createdAt: itemWorkLogs.createdAt,
    })
    .from(itemWorkLogs)
    .innerJoin(person, eq(person.id, itemWorkLogs.userId))
    .innerJoin(writer, eq(writer.id, itemWorkLogs.createdByUserId))
    .where(eq(itemWorkLogs.itemId, item.id))
    .orderBy(desc(itemWorkLogs.createdAt), desc(itemWorkLogs.id))
    .limit(MAX_LOGS_SHOWN);
  const replacements = new Map(
    rows.filter((row) => row.replacesLogId).map((row) => [row.replacesLogId!, row]),
  );
  return rows.map((row) => {
    const replaced = replacements.get(row.id);
    return {
      id: row.id,
      kind: row.kind,
      replacesLogId: row.replacesLogId,
      person: { id: row.userId, name: row.personName },
      writtenBy: row.createdByUserId !== row.userId ? { id: row.createdByUserId, name: row.writerName } : null,
      workDate: row.workDate,
      minutes: row.minutes,
      note: row.note,
      createdAt: row.createdAt,
      replacedBy: replaced ? { kind: replaced.kind, at: replaced.createdAt, name: replaced.writerName } : null,
      mayCorrect: !replaced && row.kind !== "removal" && mayCorrectLog(permissions, user.id, row.userId),
    };
  });
}
