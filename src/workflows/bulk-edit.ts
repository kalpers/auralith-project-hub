import { and, asc, count, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";

import type { Database } from "@/db";
import {
  backgroundJobs,
  bulkEditItems,
  customFields,
  itemTypes,
  priorities,
  projectComponents,
  projects,
  projectVersions,
  resolutions,
  sprints,
  users,
  workflows,
  workflowStatuses,
  workItems,
} from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import type { JsonValue } from "@/infrastructure/idempotency/request-hash";
import { runIdempotent } from "@/infrastructure/idempotency/run-idempotent";
import type { JobKind } from "@/infrastructure/jobs/job-definitions";
import { cancelJob, queueJob } from "@/infrastructure/jobs/queue-job";
import { withSavepoint, withTransaction, type Transaction } from "@/infrastructure/transactions/with-transaction";
import { writeAuditEvent } from "@/modules/auditing/write-audit-event";
import { lockRanks } from "@/modules/boards/item-ranks";
import { activeFields, changeCustomFieldValue, readFieldValues } from "@/modules/fields/field-values";
import {
  BULK_BATCH,
  bulkFieldNames,
  changedLabels,
  MAX_BULK_ITEMS,
  orderBulkChanges,
  type BulkChange,
  type BulkSkipReason,
} from "@/modules/filters/saved-filter-rules";
import { FilterError } from "@/modules/filters/filter-language";
import { savedFilterToRun } from "@/modules/filters/saved-filters";
import { announceItemChange } from "@/modules/live-updates/live-events";
import { announceBulkChanged } from "@/modules/notifications/notification-events";
import { requireUser, type Actor, type AuthorizedUser } from "@/modules/permissions/authorize";
import { getItemPermissions, holdsOnItem, itemFilter, type AuthorizedItem } from "@/modules/permissions/item-access";
import { holdsOnProject } from "@/modules/permissions/project-access";
import type { ProjectPermission } from "@/modules/permissions/project-permissions";
import { releaseChoices } from "@/modules/releases/item-releases";
import { changedIds, mayChooseVersion } from "@/modules/releases/release-rules";
import { lockSprintForPlanning, SprintRefusedError } from "@/modules/sprints/sprints";
import { matchingItemIds } from "@/modules/search/item-search";
import { writeHistory, type HistoryEntry } from "@/modules/work-items/history";
import { formatItemKey, type IdListField } from "@/modules/work-items/item-rules";
import { changeItemField, currentFieldValue } from "@/modules/work-items/work-items";

import { applyTransition, TransitionRefusedError } from "./transition-item";

export const BULK_EDIT_JOB = "items.bulk-edit";

/**
 * Bulk edit (8.6, Phase 14 D25 to D31): up to 1,000 items chosen from a list, changed by a
 * background job 100 at a time, each in its own savepoint with the requester's current access and
 * the single-edit rules. Items that can't be changed are skipped and reported with a reason. Moving
 * and deleting come with Phase 18 (C1).
 */

const jobInput = z.strictObject({ changes: z.array(z.unknown()).min(1).max(10) });
const jobResult = z.strictObject({ changed: z.number().int().nonnegative(), skipped: z.number().int().nonnegative() });
const jobCursor = jobResult;

/** Which permission each change needs, as on the item screen (D27). */
function permissionFor(change: BulkChange): ProjectPermission {
  switch (change.field) {
    case "assignee":
      return "items.assign";
    case "transition":
      return "items.transition";
    default:
      return "items.edit";
  }
}

class Skip extends Error {
  constructor(readonly reason: BulkSkipReason) {
    super(reason);
  }
}

function skipReason(error: unknown): BulkSkipReason | null {
  if (error instanceof Skip) return error.reason;
  if (error instanceof TransitionRefusedError) {
    switch (error.refusal.reason) {
      case "permission":
        return "not-allowed";
      case "fields":
        return "required-fields";
      default:
        return "no-transition";
    }
  }
  if (error instanceof SprintRefusedError) return error.reason === "sprint-full" ? "sprint-full" : "invalid-value";
  if (error instanceof AppError) {
    if (error.code === "forbidden") return "not-allowed";
    if (error.code === "not_found") return "no-access";
    if (error.code === "validation_failed") return "invalid-value";
  }
  return null;
}

async function loadItem(tx: Transaction, itemId: string) {
  const [row] = await tx
    .select({ item: workItems, project: projects, level: itemTypes.level })
    .from(workItems)
    .innerJoin(projects, eq(projects.id, workItems.projectId))
    .innerJoin(itemTypes, eq(itemTypes.id, workItems.itemTypeId))
    .where(eq(workItems.id, itemId))
    .for("no key update", { of: workItems });
  return row;
}

/** One item's changes, in the caller's savepoint. Returns whether anything changed. */
async function editItem(tx: Transaction, user: AuthorizedUser, itemId: string, changes: readonly BulkChange[]): Promise<boolean> {
  const row = await loadItem(tx, itemId);
  if (!row || row.item.organizationId !== user.organizationId) throw new Skip("no-access");
  const permissions = await getItemPermissions(tx, user.id, itemId);
  if (!permissions.has("project.browse")) throw new Skip("no-access");
  // Nothing changes in an archived project (Phase 18 D2).
  if (row.project.archivedAt) throw new Skip("not-allowed");
  for (const change of changes) {
    if (!permissions.has(permissionFor(change))) throw new Skip("not-allowed");
  }
  const authorized: AuthorizedItem = { user, ...row, permissions };
  const refresh = async () => {
    authorized.item = (await loadItem(tx, itemId))!.item;
  };
  const entries: HistoryEntry[] = [];
  let changed = false;
  for (const change of changes) {
    const item = authorized.item;
    switch (change.field) {
      case "assignee":
      case "priority":
      case "dueDate":
      case "startDate": {
        const current = await currentFieldValue(tx, item, change.field);
        const { entry } = await changeItemField(tx, authorized, change.field, change.value, current);
        if (entry) entries.push(entry);
        break;
      }
      case "labels-add":
      case "labels-remove": {
        const current = (await currentFieldValue(tx, item, "labels")) as string[];
        const next =
          change.field === "labels-add" ? changedLabels(current, change.value, []) : changedLabels(current, [], change.value);
        const { entry } = await changeItemField(tx, authorized, "labels", next, current);
        if (entry) entries.push(entry);
        break;
      }
      case "components-add":
      case "components-remove":
      case "fixVersions-add":
      case "fixVersions-remove":
      case "affectsVersions-add":
      case "affectsVersions-remove": {
        // Phase 15 D24: as the item screen saves them; subtasks follow their parent's versions.
        const [field, how] = change.field.split("-") as [IdListField, "add" | "remove"];
        if (field !== "components" && row.level === "subtask") throw new Skip("subtask-versions");
        const current = (await currentFieldValue(tx, item, field)) as string[];
        const next = how === "add" ? changedIds(current, change.value, []) : changedIds(current, [], change.value);
        const { entry } = await changeItemField(tx, authorized, field, next, current);
        if (entry) entries.push(entry);
        break;
      }
      case "sprint": {
        // Only standard items of a Scrum project go into sprints; subtasks follow their parent (5.1).
        if (row.project.template !== "scrum" || row.level !== "standard") throw new Skip("invalid-value");
        const current = item.sprintId;
        if (current === change.value) break;
        if (current !== null && change.value === null) {
          const [old] = await tx.select({ state: sprints.state }).from(sprints).where(eq(sprints.id, current));
          // A Done item keeps the completed sprint it finished in (Phase 8 D2).
          if (old?.state === "completed") break;
        }
        if (change.value !== null) await lockSprintForPlanning(tx, row.project.id, change.value, 1);
        await tx
          .update(workItems)
          .set({ sprintId: change.value, version: sql`${workItems.version} + 1`, updatedAt: sql`now()` })
          .where(eq(workItems.id, item.id));
        entries.push({ field: "sprint", from: current, to: change.value });
        break;
      }
      case "custom": {
        const field = (await activeFields(tx, row.project.id, item.itemTypeId)).find((f) => f.id === change.fieldId);
        if (!field || field.type === "long-text") throw new Skip("invalid-value");
        const current = (await readFieldValues(tx, [item.id], [field.id])).get(item.id)?.[field.id] ?? null;
        const { entry } = await changeCustomFieldValue(tx, authorized, field, current, change.value);
        if (entry) entries.push(entry);
        break;
      }
      case "transition": {
        // Fields first, in their own history, so the transition's rules see them (D26).
        if (entries.length > 0) {
          await writeHistory(tx, item, user.id, entries.splice(0), false);
          changed = true;
        }
        if (item.statusId === change.toStatusId) break;
        await applyTransition(
          tx,
          authorized,
          { shownStatusId: item.statusId, toStatusId: change.toStatusId, resolutionId: change.resolutionId },
          false,
        );
        changed = true;
        break;
      }
    }
    await refresh();
  }
  if (entries.length > 0) {
    // One notice for the whole edit, not one per item (C5).
    await writeHistory(tx, authorized.item, user.id, entries, false);
    changed = true;
  }
  if (changed) {
    await announceItemChange(tx, {
      projectId: authorized.item.projectId,
      itemId: authorized.item.id,
      parentId: authorized.item.parentId,
      change: "updated",
    });
  }
  return changed;
}

/** The requester as of now: someone deactivated meanwhile can change nothing. */
async function requester(tx: Transaction, userId: string): Promise<AuthorizedUser | null> {
  const [row] = await tx.select().from(users).where(eq(users.id, userId));
  if (!row || row.status !== "active") return null;
  return {
    id: row.id,
    organizationId: row.organizationId,
    email: row.email,
    name: row.name,
    passwordHash: null,
    hasTwoStep: false,
    mustSetUpTwoStep: false,
    permissions: new Set(),
  };
}

const bulkEdit: JobKind<z.infer<typeof jobInput>, z.infer<typeof jobCursor>, z.infer<typeof jobResult>> = {
  input: jobInput,
  cursor: jobCursor,
  result: jobResult,
  step: async ({ tx, jobId, organizationId, requestedByUserId, input, cursor }) => {
    const changes = orderBulkChanges(input.changes);
    const totals = cursor ?? { changed: 0, skipped: 0 };
    const batch = await tx
      .select({ itemId: bulkEditItems.itemId, projectId: workItems.projectId })
      .from(bulkEditItems)
      .innerJoin(workItems, eq(workItems.id, bulkEditItems.itemId))
      .where(and(eq(bulkEditItems.jobId, jobId), eq(bulkEditItems.outcome, "pending")))
      .orderBy(asc(bulkEditItems.position))
      .limit(BULK_BATCH);
    const user = requestedByUserId ? await requester(tx, requestedByUserId) : null;
    // A sprint change takes the project's ranks first, as planning does (Phase 8 D4).
    if (user && changes?.some((change) => change.field === "sprint")) {
      for (const projectId of [...new Set(batch.map((row) => row.projectId))].sort()) {
        await lockRanks(tx, projectId, "shared");
      }
    }
    let changed = 0;
    let skipped = 0;
    for (const { itemId } of batch) {
      let outcome: { outcome: "changed" | "skipped"; reason: BulkSkipReason | null };
      if (!user || !changes) {
        outcome = { outcome: "skipped", reason: !user ? "no-access" : "invalid-value" };
      } else {
        try {
          await withSavepoint(tx, async (savepoint) => {
            await editItem(savepoint, user, itemId, changes);
          });
          outcome = { outcome: "changed", reason: null };
        } catch (error) {
          const reason = skipReason(error);
          if (!reason) throw error;
          outcome = { outcome: "skipped", reason };
        }
      }
      if (outcome.outcome === "changed") changed += 1;
      else skipped += 1;
      await tx
        .update(bulkEditItems)
        .set(outcome)
        .where(and(eq(bulkEditItems.jobId, jobId), eq(bulkEditItems.itemId, itemId)));
    }
    const result = { changed: totals.changed + changed, skipped: totals.skipped + skipped };
    if (batch.length === BULK_BATCH) {
      return { processed: changed, skipped, done: false, cursor: result };
    }
    if (requestedByUserId && result.changed > 0) {
      await announceBulkChanged(tx, { organizationId, jobId, actorUserId: requestedByUserId });
    }
    return { processed: changed, skipped, done: true, result };
  },
};

export const bulkEditKinds = { [BULK_EDIT_JOB]: bulkEdit };

const startInput = z.strictObject({
  /** Items chosen on the list, or none to take every result of the filter, up to 1,000 (D25). */
  itemIds: z.array(z.uuid()).max(MAX_BULK_ITEMS).nullable(),
  /** The filter shown, for "select all". */
  text: z.string().max(2000),
  /** Or the saved filter shown, unedited, which runs as the list ran it (C4). */
  filterId: z.uuid().nullable().default(null),
  changes: z.array(z.unknown()).min(1).max(10),
  requestKey: z.string().min(1).max(200),
});

/**
 * Starts a bulk edit (8.6, D25 to D27): the items are fixed now, among those the person can view.
 * Changes are checked for their form; whether each applies is decided per item when it runs. A
 * transition or sprint change needs all items in one project. One running bulk edit per person.
 */
export async function startBulkEdit(
  database: Database,
  actor: Actor | null,
  input: z.input<typeof startInput>,
): Promise<{ jobId: string }> {
  return withTransaction(database, async (tx) => {
    const user = await requireUser(tx, actor);
    const parsed = startInput.safeParse(input);
    if (!parsed.success) throw new AppError("validation_failed");
    const { requestKey, ...request } = parsed.data;
    return runIdempotent(tx, {
      organizationId: user.organizationId,
      actorUserId: user.id,
      operation: "items.bulk-edit",
      key: requestKey,
      input: request as unknown as JsonValue,
      authorize: async () => {},
      execute: async () => {
        const changes = orderBulkChanges(request.changes);
        if (!changes) throw new AppError("validation_failed");
        // Locked, so two starts at once don't both pass the one-at-a-time check.
        await tx.select({ id: users.id }).from(users).where(eq(users.id, user.id)).for("update");
        const [running] = await tx
          .select({ id: backgroundJobs.id })
          .from(backgroundJobs)
          .where(
            and(
              eq(backgroundJobs.kind, BULK_EDIT_JOB),
              eq(backgroundJobs.requestedByUserId, user.id),
              inArray(backgroundJobs.status, ["queued", "running"]),
            ),
          )
          .limit(1);
        if (running) throw new AppError("conflict");

        let ids: string[];
        if (request.itemIds) {
          const wanted = [...new Set(request.itemIds)];
          const visible = wanted.length
            ? await tx
                .select({ id: workItems.id })
                .from(workItems)
                .where(
                  and(
                    inArray(workItems.id, wanted),
                    eq(workItems.organizationId, user.organizationId),
                    itemFilter(user.id, "project.browse"),
                  ),
                )
            : [];
          const shown = new Set(visible.map((row) => row.id));
          ids = wanted.filter((id) => shown.has(id));
        } else {
          const found = await filterResults(tx, user, request.text, request.filterId);
          if (found === null) throw new AppError("validation_failed");
          ids = found;
        }
        if (ids.length === 0) throw new AppError("validation_failed");

        const projectRows = await tx
          .selectDistinct({ projectId: workItems.projectId, sbuId: projects.sbuId })
          .from(workItems)
          .innerJoin(projects, eq(projects.id, workItems.projectId))
          .where(inArray(workItems.id, ids));
        const projectIds = projectRows.map((row) => row.projectId).sort();
        await checkChanges(tx, user, changes, projectIds);

        const jobId = await queueJob(tx, bulkEditKinds, {
          organizationId: user.organizationId,
          kind: BULK_EDIT_JOB,
          input: { changes },
          requestedByUserId: user.id,
          totalCount: ids.length,
        });
        await tx.insert(bulkEditItems).values(
          ids.map((itemId, position) => ({ jobId, organizationId: user.organizationId, itemId, position })),
        );
        await writeAuditEvent(tx, {
          organizationId: user.organizationId,
          event: "items.bulk-edit-started",
          actor: { type: "user", userId: user.id },
          target: { type: "job", id: jobId },
          details: { count: ids.length, projectIds: projectIds.slice(0, 200), fields: bulkFieldNames(changes) },
          sbuId: projectRows.length === 1 ? projectRows[0].sbuId : null,
          requestId: actor?.requestId,
        });
        return { jobId };
      },
    });
  });
}

/**
 * Every result of the filter shown, up to 1,000, in its order (D25): its text, or a saved filter run
 * as the list runs it. Null for a mistake in the text.
 */
async function filterResults(
  tx: Transaction,
  user: AuthorizedUser,
  text: string,
  filterId: string | null,
): Promise<string[] | null> {
  const saved = filterId ? await savedFilterToRun(tx, user, filterId) : null;
  try {
    return await matchingItemIds(tx, user, saved?.query ?? text, MAX_BULK_ITEMS, { lenient: saved?.lenient ?? false });
  } catch (error) {
    if (error instanceof FilterError) return null;
    throw error;
  }
}

/** The values a bulk edit names exist where they must (D26). Per item, the job checks the rest. */
async function checkChanges(tx: Transaction, user: AuthorizedUser, changes: readonly BulkChange[], projectIds: string[]) {
  const invalid = () => new AppError("validation_failed");
  for (const change of changes) {
    switch (change.field) {
      case "assignee":
        if (change.value) {
          const [person] = await tx
            .select({ id: users.id })
            .from(users)
            .where(and(eq(users.id, change.value), eq(users.organizationId, user.organizationId), eq(users.status, "active")));
          if (!person) throw invalid();
        }
        break;
      case "priority": {
        const [priority] = await tx
          .select({ id: priorities.id })
          .from(priorities)
          .where(and(eq(priorities.id, change.value), eq(priorities.organizationId, user.organizationId), isNull(priorities.archivedAt)));
        if (!priority) throw invalid();
        break;
      }
      case "components-add":
      case "components-remove": {
        // Components belong to one project, so the items must too (Phase 15 D24).
        if (projectIds.length !== 1) throw invalid();
        const found = await tx
          .select({ id: projectComponents.id })
          .from(projectComponents)
          .where(
            and(
              inArray(projectComponents.id, change.value),
              eq(projectComponents.projectId, projectIds[0]),
              isNull(projectComponents.deletedAt),
            ),
          );
        if (found.length !== new Set(change.value).size) throw invalid();
        break;
      }
      case "fixVersions-add":
      case "fixVersions-remove":
      case "affectsVersions-add":
      case "affectsVersions-remove": {
        if (projectIds.length !== 1) throw invalid();
        const found = await tx
          .select({ id: projectVersions.id, state: projectVersions.state })
          .from(projectVersions)
          .where(
            and(
              inArray(projectVersions.id, change.value),
              eq(projectVersions.projectId, projectIds[0]),
              isNull(projectVersions.deletedAt),
            ),
          );
        if (found.length !== new Set(change.value).size) throw invalid();
        // Archived versions can be removed but not newly given (D12).
        if (change.field.endsWith("-add") && found.some((version) => !mayChooseVersion(version.state))) throw invalid();
        break;
      }
      case "sprint":
        if (projectIds.length !== 1) throw invalid();
        if (change.value) {
          const [sprint] = await tx
            .select({ id: sprints.id })
            .from(sprints)
            .where(and(eq(sprints.id, change.value), eq(sprints.projectId, projectIds[0])));
          if (!sprint) throw invalid();
        }
        break;
      case "custom": {
        const [field] = await tx
          .select({ type: customFields.type })
          .from(customFields)
          .where(and(eq(customFields.id, change.fieldId), eq(customFields.organizationId, user.organizationId)));
        if (!field || field.type === "long-text") throw invalid();
        break;
      }
      case "transition": {
        if (projectIds.length !== 1) throw invalid();
        const [status] = await tx
          .select({ id: workflowStatuses.id })
          .from(workflowStatuses)
          .innerJoin(workflows, eq(workflows.id, workflowStatuses.workflowId))
          .where(and(eq(workflowStatuses.id, change.toStatusId), eq(workflows.projectId, projectIds[0])));
        if (!status) throw invalid();
        if (change.resolutionId) {
          const [resolution] = await tx
            .select({ id: resolutions.id })
            .from(resolutions)
            .where(and(eq(resolutions.id, change.resolutionId), eq(resolutions.organizationId, user.organizationId), isNull(resolutions.archivedAt)));
          if (!resolution) throw invalid();
        }
        break;
      }
      default:
        break;
    }
  }
}

/** The requester's own bulk edit; anyone else's, or a missing one, is not found (D29). */
async function requireOwnJob(tx: Transaction, actor: Actor | null, jobId: string) {
  const user = await requireUser(tx, actor);
  const [job] = await tx
    .select()
    .from(backgroundJobs)
    .where(
      and(
        eq(backgroundJobs.id, jobId),
        eq(backgroundJobs.kind, BULK_EDIT_JOB),
        eq(backgroundJobs.requestedByUserId, user.id),
      ),
    );
  if (!job) throw new AppError("not_found");
  return { user, job };
}

/**
 * A bulk edit's progress and result, for the person who started it (D28, D29). Skipped items show
 * by key only while they can view them; the rest are counted.
 */
export async function getBulkEdit(database: Database, actor: Actor | null, jobId: string) {
  return withTransaction(database, async (tx) => {
    const { user, job } = await requireOwnJob(tx, actor, jobId);
    const counts = await tx
      .select({ outcome: bulkEditItems.outcome, total: count() })
      .from(bulkEditItems)
      .where(eq(bulkEditItems.jobId, job.id))
      .groupBy(bulkEditItems.outcome);
    const countOf = (outcome: string) => counts.find((row) => row.outcome === outcome)?.total ?? 0;
    const skippedRows = await tx
      .select({
        number: workItems.number,
        summary: workItems.summary,
        projectKey: projects.key,
        reason: bulkEditItems.reason,
        shown: holdsOnItem(sql`${user.id}::uuid`, sql`${workItems.id}`, "project.browse"),
      })
      .from(bulkEditItems)
      .innerJoin(workItems, eq(workItems.id, bulkEditItems.itemId))
      .innerJoin(projects, eq(projects.id, workItems.projectId))
      .where(and(eq(bulkEditItems.jobId, job.id), eq(bulkEditItems.outcome, "skipped")))
      .orderBy(asc(bulkEditItems.position));
    const shownSkipped = skippedRows.filter((row) => row.shown);
    const changes = orderBulkChanges((job.input as { changes?: unknown }).changes) ?? [];
    return {
      id: job.id,
      status: job.status,
      total: job.totalCount ?? countOf("pending") + countOf("changed") + countOf("skipped"),
      pending: countOf("pending"),
      changed: countOf("changed"),
      skipped: countOf("skipped"),
      fields: bulkFieldNames(changes),
      skippedItems: shownSkipped.map((row) => ({
        key: formatItemKey(row.projectKey, row.number),
        summary: row.summary,
        reason: row.reason!,
      })),
      /** Skipped items the person can no longer view: a count, never keys (D28). */
      hiddenSkipped: skippedRows.length - shownSkipped.length,
      cancelRequested: job.cancelRequestedAt !== null,
      createdAt: job.createdAt,
      finishedAt: job.finishedAt,
    };
  });
}

/** Stops a bulk edit after its current batch (D29). Items already changed stay changed. */
export async function cancelBulkEdit(database: Database, actor: Actor | null, jobId: string): Promise<void> {
  await withTransaction(database, async (tx) => {
    const { job } = await requireOwnJob(tx, actor, jobId);
    await cancelJob(tx, job.id);
  });
}

/**
 * What the bulk edit form offers for a selection (D26): how many items, their projects, and for one
 * project its statuses, sprints and fields. People offered are those every project lets be
 * assigned. Only items the person can view count.
 */
export async function getBulkEditOptions(
  database: Database,
  actor: Actor | null,
  input: { itemIds: string[] | null; text: string; filterId?: string | null },
) {
  return withTransaction(database, async (tx) => {
    const user = await requireUser(tx, actor);
    let ids: string[];
    if (input.itemIds) {
      const wanted = [...new Set(input.itemIds)].slice(0, MAX_BULK_ITEMS);
      ids = wanted.length
        ? (
            await tx
              .select({ id: workItems.id })
              .from(workItems)
              .where(
                and(
                  inArray(workItems.id, wanted),
                  eq(workItems.organizationId, user.organizationId),
                  itemFilter(user.id, "project.browse"),
                ),
              )
          ).map((row) => row.id)
        : [];
    } else {
      ids = (await filterResults(tx, user, input.text, input.filterId ?? null)) ?? [];
    }
    const projectRows = ids.length
      ? await tx
          .selectDistinct({ id: projects.id, key: projects.key, name: projects.name, template: projects.template })
          .from(workItems)
          .innerJoin(projects, eq(projects.id, workItems.projectId))
          .where(inArray(workItems.id, ids))
      : [];
    const single = projectRows.length === 1 ? projectRows[0] : null;
    const people =
      projectRows.length === 0
        ? []
        : await tx
            .select({ id: users.id, name: users.name, email: users.email })
            .from(users)
            .where(
              and(
                eq(users.organizationId, user.organizationId),
                eq(users.status, "active"),
                ...projectRows.map((project) => holdsOnProject(sql`${users.id}`, project.id, "items.be-assigned")),
              ),
            )
            .orderBy(asc(sql`lower(${users.name})`), asc(users.id))
            .limit(500);
    const priorityList = await tx
      .select({ id: priorities.id, name: priorities.name })
      .from(priorities)
      .where(and(eq(priorities.organizationId, user.organizationId), isNull(priorities.archivedAt)))
      .orderBy(asc(priorities.rank));
    const statuses = single
      ? await tx
          .select({ id: workflowStatuses.id, name: workflowStatuses.name, category: workflowStatuses.category })
          .from(workflowStatuses)
          .innerJoin(workflows, eq(workflows.id, workflowStatuses.workflowId))
          .where(and(eq(workflows.projectId, single.id), sql`${workflowStatuses.removedAt} is null`))
          .orderBy(asc(workflowStatuses.position))
      : [];
    const resolutionList = await tx
      .select({ id: resolutions.id, name: resolutions.name })
      .from(resolutions)
      .where(and(eq(resolutions.organizationId, user.organizationId), isNull(resolutions.archivedAt)))
      .orderBy(desc(resolutions.isDefault), asc(resolutions.rank));
    const sprintList =
      single?.template === "scrum"
        ? await tx
            .select({ id: sprints.id, name: sprints.name, state: sprints.state })
            .from(sprints)
            .where(and(eq(sprints.projectId, single.id), sql`${sprints.deletedAt} is null`, sql`${sprints.state} <> 'completed'`))
            .orderBy(asc(sprints.state), asc(sprints.position))
        : [];
    // Components and versions of the one project the items are in (Phase 15 D24).
    const releases = single ? await releaseChoices(tx, single.id) : { components: [], versions: [] };
    const fields = ids.length
      ? await tx
          .selectDistinct({ id: customFields.id, name: customFields.name, type: customFields.type })
          .from(customFields)
          .innerJoin(sql`project_item_type_fields f`, sql`f.field_id = ${customFields.id}`)
          .where(
            and(
              eq(customFields.organizationId, user.organizationId),
              sql`${customFields.retiredAt} is null`,
              sql`${customFields.type} <> 'long-text'`,
              inArray(sql`f.project_id`, projectRows.map((project) => project.id)),
            ),
          )
      : [];
    const options = fields.length
      ? await tx.execute<{ id: string; field_id: string; name: string }>(
          sql`select o.id, o.field_id, o.name from custom_field_options o where o.retired_at is null and ${inArray(sql`o.field_id`, fields.map((field) => field.id))} order by o.position, o.id`,
        )
      : [];
    return {
      count: ids.length,
      itemIds: ids,
      projects: projectRows.map(({ key, name }) => ({ key, name })),
      people,
      priorities: priorityList,
      statuses,
      resolutions: resolutionList,
      sprints: sprintList,
      components: releases.components,
      versions: releases.versions,
      fields: fields
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((field) => ({
          ...field,
          options: [...options].filter((option) => option.field_id === field.id).map(({ id, name }) => ({ id, name })),
        })),
    };
  });
}
