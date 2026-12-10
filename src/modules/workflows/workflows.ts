import { and, asc, count, desc, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";

import type { Database } from "@/db";
import {
  backgroundJobs,
  resolutions,
  users,
  workflows,
  workflowStatuses,
  workflowTransitions,
  workflowVersions,
  workItems,
} from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import { queueJob } from "@/infrastructure/jobs/queue-job";
import { withTransaction, type Transaction } from "@/infrastructure/transactions/with-transaction";
import { writeAuditEvent } from "@/modules/auditing/write-audit-event";
import { syncBoardWithWorkflow } from "@/modules/boards/boards";
import { announceProjectChange } from "@/modules/live-updates/live-events";
import type { Actor } from "@/modules/permissions/authorize";
import { requireProjectPermission } from "@/modules/permissions/project-access";
import {
  PROJECT_PERMISSIONS,
  type ProjectTemplate,
} from "@/modules/permissions/project-permissions";

import { statusMoveKinds, STATUS_MOVE_JOB } from "./status-move-job";
import {
  diffWorkflow,
  normalizeStatusName,
  normalizeTransitionName,
  starterDefinition,
  TEMPLATE_STARTERS,
  validateWorkflow,
  workflowDefinitionSchema,
  type StatusCategory,
  type TransitionRow,
  type WorkflowDefinition,
} from "./workflow-rules";

type WorkflowRow = typeof workflows.$inferSelect;
export type StatusRow = {
  id: string;
  name: string;
  category: StatusCategory;
  position: number;
  isInitial: boolean;
  removed: boolean;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * A workflow's statuses, removed ones included, and its transitions, as items and the editor use
 * them. A command that sets an item's status from it passes `lock`: publishing waits for it, and it
 * waits for publishing, so no item lands in a status a publish is removing (C1).
 */
export async function loadWorkflow(tx: Transaction, projectId: string, options: { lock?: boolean } = {}) {
  const query = tx.select().from(workflows).where(eq(workflows.projectId, projectId)).$dynamic();
  const [workflow] = options.lock ? await query.for("key share") : await query;
  if (!workflow) throw new Error("Project has no workflow");
  const statuses: StatusRow[] = (
    await tx
      .select({
        id: workflowStatuses.id,
        name: workflowStatuses.name,
        category: workflowStatuses.category,
        position: workflowStatuses.position,
        isInitial: workflowStatuses.isInitial,
        removedAt: workflowStatuses.removedAt,
      })
      .from(workflowStatuses)
      .where(eq(workflowStatuses.workflowId, workflow.id))
      .orderBy(asc(workflowStatuses.position), asc(workflowStatuses.name))
  ).map(({ removedAt, ...status }) => ({ ...status, removed: removedAt !== null }));
  const transitions: TransitionRow[] = await tx
    .select({
      id: workflowTransitions.id,
      fromStatusId: workflowTransitions.fromStatusId,
      toStatusId: workflowTransitions.toStatusId,
      name: workflowTransitions.name,
      permission: workflowTransitions.permission,
      requiredFields: workflowTransitions.requiredFields,
    })
    .from(workflowTransitions)
    .where(eq(workflowTransitions.workflowId, workflow.id))
    .orderBy(asc(workflowTransitions.id));
  return { workflow, statuses, transitions };
}

/** The published workflow as a definition, with real IDs. */
function definitionOf(statuses: StatusRow[], transitions: TransitionRow[]): WorkflowDefinition {
  const live = statuses.filter((status) => !status.removed);
  const position = new Map(live.map((status, index) => [status.id, index]));
  return {
    initial: live.find((status) => status.isInitial)?.id ?? "",
    statuses: live.map(({ id, name, category }) => ({ id, name, category })),
    transitions: [...transitions]
      .sort(
        (a, b) =>
          (position.get(a.toStatusId) ?? 0) - (position.get(b.toStatusId) ?? 0) ||
          (a.fromStatusId === null ? -1 : (position.get(a.fromStatusId) ?? 0)) -
            (b.fromStatusId === null ? -1 : (position.get(b.fromStatusId) ?? 0)),
      )
      .map((t) => ({
        from: t.fromStatusId,
        to: t.toStatusId,
        name: t.name,
        permission: t.permission,
        requiredFields: [...t.requiredFields],
      })),
  };
}

/**
 * Writes a valid definition over a workflow's live statuses and transitions, in the caller's
 * transaction (D13). Statuses left out are marked removed, never deleted (D3); new ones get IDs.
 * Returns the definition with real IDs.
 */
async function writeDefinition(
  tx: Transaction,
  workflow: { id: string; organizationId: string },
  live: StatusRow[],
  definition: WorkflowDefinition,
): Promise<WorkflowDefinition> {
  const liveIds = new Set(live.map((status) => status.id));
  const kept = definition.statuses.filter((status) => liveIds.has(status.id));
  const removed = live.filter((status) => !definition.statuses.some((s) => s.id === status.id));
  const name = (raw: string) => normalizeStatusName(raw)!;

  if (removed.length > 0) {
    await tx
      .update(workflowStatuses)
      .set({ removedAt: sql`now()`, isInitial: false })
      .where(inArray(workflowStatuses.id, removed.map((status) => status.id)));
  }
  // Names and the initial flag are unique among live statuses, so a swap of two names goes through
  // names no status can have (an ID) first.
  if (kept.length > 0) {
    await tx
      .update(workflowStatuses)
      .set({ name: sql`${workflowStatuses.id}::text`, isInitial: false })
      .where(inArray(workflowStatuses.id, kept.map((status) => status.id)));
  }
  const ids = new Map<string, string>();
  for (const [position, status] of definition.statuses.entries()) {
    if (liveIds.has(status.id)) {
      ids.set(status.id, status.id);
      await tx
        .update(workflowStatuses)
        .set({ name: name(status.name), category: status.category, position })
        .where(eq(workflowStatuses.id, status.id));
    } else {
      const [row] = await tx
        .insert(workflowStatuses)
        .values({
          organizationId: workflow.organizationId,
          workflowId: workflow.id,
          name: name(status.name),
          category: status.category,
          position,
        })
        .returning({ id: workflowStatuses.id });
      ids.set(status.id, row.id);
    }
  }
  const initial = ids.get(definition.initial)!;
  await tx.update(workflowStatuses).set({ isInitial: true }).where(eq(workflowStatuses.id, initial));

  await tx.delete(workflowTransitions).where(eq(workflowTransitions.workflowId, workflow.id));
  const transitions = definition.transitions.map((t) => ({
    from: t.from === null ? null : ids.get(t.from)!,
    to: ids.get(t.to)!,
    name: normalizeTransitionName(t.name)!,
    permission: t.permission,
    requiredFields: [...new Set(t.requiredFields)],
  }));
  if (transitions.length > 0) {
    await tx.insert(workflowTransitions).values(
      transitions.map((t) => ({
        organizationId: workflow.organizationId,
        workflowId: workflow.id,
        fromStatusId: t.from,
        toStatusId: t.to,
        name: t.name,
        permission: t.permission,
        requiredFields: t.requiredFields,
      })),
    );
  }
  return {
    initial,
    statuses: definition.statuses.map((status) => ({
      id: ids.get(status.id)!,
      name: name(status.name),
      category: status.category,
    })),
    transitions,
  };
}

/**
 * Gives a new project its template's starter workflow as version 1 (1.3, 3.2, D4). Called by the
 * command creating the project.
 */
export async function applyStarterWorkflow(
  tx: Transaction,
  project: { id: string; organizationId: string; template: ProjectTemplate },
): Promise<void> {
  const [workflow] = await tx
    .insert(workflows)
    .values({ organizationId: project.organizationId, projectId: project.id })
    .returning();
  const definition = await writeDefinition(
    tx,
    workflow,
    [],
    starterDefinition(TEMPLATE_STARTERS[project.template]),
  );
  await tx.insert(workflowVersions).values({
    organizationId: project.organizationId,
    workflowId: workflow.id,
    version: 1,
    definition,
  });
}

/** The status a new item in the project starts in (D5). Locked against publishing, as `loadWorkflow`. */
export async function initialStatusId(tx: Transaction, projectId: string): Promise<string> {
  await tx.select({ id: workflows.id }).from(workflows).where(eq(workflows.projectId, projectId)).for("key share");
  const [row] = await tx
    .select({ id: workflowStatuses.id })
    .from(workflowStatuses)
    .innerJoin(workflows, eq(workflows.id, workflowStatuses.workflowId))
    .where(
      and(
        eq(workflows.projectId, projectId),
        eq(workflowStatuses.isInitial, true),
        isNull(workflowStatuses.removedAt),
      ),
    );
  if (!row) throw new Error("Workflow has no initial status");
  return row.id;
}

/**
 * The statuses a new item may start in besides the initial one (Phase 19 D12): those the workflow
 * lets an item reach straight from the initial status, by a transition that needs no permission
 * and no field, and that don't finish the work (a resolution would be needed). Locked against
 * publishing, as `initialStatusId`.
 */
export async function startableStatuses(tx: Transaction, projectId: string) {
  const initial = await initialStatusId(tx, projectId);
  const rows = await tx
    .select({ id: workflowStatuses.id, name: workflowStatuses.name, isInitial: workflowStatuses.isInitial })
    .from(workflowStatuses)
    .innerJoin(workflows, eq(workflows.id, workflowStatuses.workflowId))
    .where(
      and(
        eq(workflows.projectId, projectId),
        isNull(workflowStatuses.removedAt),
        sql`${workflowStatuses.category} <> 'done'`,
        or(
          eq(workflowStatuses.isInitial, true),
          sql`exists (
            select 1 from workflow_transitions t
            where t.workflow_id = ${workflows.id} and t.to_status_id = ${workflowStatuses.id}
              and (t.from_status_id is null or t.from_status_id = ${initial})
              and t.permission is null and cardinality(t.required_fields) = 0
          )`,
        ),
      ),
    )
    .orderBy(asc(workflowStatuses.position));
  return rows;
}

/** A chosen starting status, if the workflow allows it (D12); else the same refusal as any bad input. */
export async function startingStatusId(tx: Transaction, projectId: string, statusId: string): Promise<string> {
  if (!(await startableStatuses(tx, projectId)).some((status) => status.id === statusId)) {
    throw new AppError("validation_failed");
  }
  return statusId;
}

/** The organization's resolutions, the default first (3.6, C5). */
export async function listResolutions(tx: Transaction, organizationId: string) {
  return tx
    .select({ id: resolutions.id, name: resolutions.name, rank: resolutions.rank })
    .from(resolutions)
    .where(and(eq(resolutions.organizationId, organizationId), isNull(resolutions.archivedAt)))
    .orderBy(desc(resolutions.isDefault), asc(resolutions.rank));
}

const ACTIVE_JOB = ["queued", "running"] as const;

async function moveJob(tx: Transaction, workflow: WorkflowRow) {
  if (!workflow.moveJobId) return null;
  const [job] = await tx
    .select({
      id: backgroundJobs.id,
      status: backgroundJobs.status,
      processed: backgroundJobs.processedCount,
      total: backgroundJobs.totalCount,
      finishedAt: backgroundJobs.finishedAt,
    })
    .from(backgroundJobs)
    .where(eq(backgroundJobs.id, workflow.moveJobId));
  return job ?? null;
}

/** How many items are in each status, hidden ones included; for project administrators only. */
async function itemCounts(tx: Transaction, projectId: string): Promise<Record<string, number>> {
  const rows = await tx
    .select({ statusId: workItems.statusId, total: count() })
    .from(workItems)
    .where(eq(workItems.projectId, projectId))
    .groupBy(workItems.statusId);
  return Object.fromEntries(rows.map((row) => [row.statusId, row.total]));
}

/**
 * A project's workflow (D15). Anyone who can browse the project sees the published one; people who
 * administer it also see the draft, versions, item counts per status and the status move's progress.
 */
export async function getWorkflow(database: Database, actor: Actor | null, input: { projectKey: string }) {
  return withTransaction(database, async (tx) => {
    const { project, permissions } = await requireProjectPermission(
      tx,
      actor,
      { key: input.projectKey },
      "project.browse",
    );
    const { workflow, statuses, transitions } = await loadWorkflow(tx, project.id);
    const published = definitionOf(statuses, transitions);
    const mayAdminister = permissions.has("project.administer");
    let admin = null;
    if (mayAdminister) {
      const counts = await itemCounts(tx, project.id);
      const versions = await tx
        .select({
          version: workflowVersions.version,
          publishedAt: workflowVersions.publishedAt,
          publishedByName: users.name,
        })
        .from(workflowVersions)
        .leftJoin(users, eq(users.id, workflowVersions.publishedByUserId))
        .where(eq(workflowVersions.workflowId, workflow.id))
        .orderBy(desc(workflowVersions.version))
        .limit(50);
      const [draftBy] = workflow.draftUpdatedByUserId
        ? await tx.select({ name: users.name }).from(users).where(eq(users.id, workflow.draftUpdatedByUserId))
        : [];
      const job = await moveJob(tx, workflow);
      admin = {
        draft: workflow.draft,
        draftUpdatedAt: workflow.draftUpdatedAt,
        draftUpdatedByName: draftBy?.name ?? null,
        versions,
        counts,
        // Removed statuses that still hold items, until the status move has moved them (D14).
        waiting: statuses
          .filter((status) => status.removed && (counts[status.id] ?? 0) > 0)
          .map((status) => ({ id: status.id, name: status.name, items: counts[status.id] })),
        job: job && {
          status: job.status,
          processed: job.processed,
          total: job.total,
          finishedAt: job.finishedAt,
        },
      };
    }
    return {
      project: {
        id: project.id,
        key: project.key,
        name: project.name,
        color: project.color,
        template: project.template,
      },
      permissions: PROJECT_PERMISSIONS.filter((permission) => permissions.has(permission)),
      workflowId: workflow.id,
      version: workflow.version,
      publishedVersion: workflow.publishedVersion,
      published,
      admin,
    };
  });
}

/**
 * Locks the workflow for a change by someone who administers the project, checking its version.
 * Publishing locks it fully, so commands setting statuses wait; a draft only needs to keep other
 * admins out.
 */
async function lockForChange(
  tx: Transaction,
  actor: Actor | null,
  input: { projectId: string; expectedVersion: number },
  strength: "update" | "no key update" = "no key update",
) {
  const { user, project } = await requireProjectPermission(
    tx,
    actor,
    { id: input.projectId },
    "project.administer",
  );
  const [workflow] = await tx
    .select()
    .from(workflows)
    .where(eq(workflows.projectId, project.id))
    .for(strength);
  if (!workflow) throw new Error("Project has no workflow");
  if (workflow.version !== input.expectedVersion) throw new AppError("conflict");
  return { user, project, workflow };
}

function parseDefinition(value: unknown): WorkflowDefinition {
  const parsed = workflowDefinitionSchema.safeParse(value);
  if (!parsed.success) throw new AppError("validation_failed");
  return parsed.data;
}

/** Saves unpublished edits (D13). The workflow's version stops two admins overwriting each other. */
export async function saveWorkflowDraft(
  database: Database,
  actor: Actor | null,
  input: { projectId: string; expectedVersion: number; draft: unknown },
): Promise<{ version: number }> {
  return withTransaction(database, async (tx) => {
    const { user, workflow } = await lockForChange(tx, actor, input);
    const draft = parseDefinition(input.draft);
    const [row] = await tx
      .update(workflows)
      .set({
        draft,
        draftUpdatedByUserId: user.id,
        draftUpdatedAt: sql`now()`,
        version: sql`${workflows.version} + 1`,
      })
      .where(eq(workflows.id, workflow.id))
      .returning({ version: workflows.version });
    return row;
  });
}

export async function discardWorkflowDraft(
  database: Database,
  actor: Actor | null,
  input: { projectId: string; expectedVersion: number },
): Promise<void> {
  await withTransaction(database, async (tx) => {
    const { workflow } = await lockForChange(tx, actor, input);
    await tx
      .update(workflows)
      .set({
        draft: null,
        draftUpdatedByUserId: null,
        draftUpdatedAt: null,
        version: sql`${workflows.version} + 1`,
      })
      .where(eq(workflows.id, workflow.id));
  });
}

export type PublishResult = { version: number; jobId: string | null };

/**
 * Publishes a definition as the next version (3.3, 3.7, D13): checks it (D6), writes the live
 * statuses and transitions, keeps a snapshot and audits it, in one transaction. Removed statuses
 * that hold items need a target each; their items, and items whose status changed category, are
 * moved by the status move job afterwards (C1, D14).
 */
export async function publishWorkflow(
  database: Database,
  actor: Actor | null,
  input: {
    projectId: string;
    expectedVersion: number;
    definition: unknown;
    /** For each removed status that holds items, the status (in the definition) they move to. */
    moves: Record<string, string>;
  },
): Promise<PublishResult> {
  return withTransaction(database, async (tx) => {
    const { user, project, workflow } = await lockForChange(tx, actor, input, "update");
    const definition = parseDefinition(input.definition);
    if (validateWorkflow(definition).length > 0) throw new AppError("validation_failed");

    const job = await moveJob(tx, workflow);
    if (job && (ACTIVE_JOB as readonly string[]).includes(job.status)) throw new AppError("conflict");

    const { statuses, transitions } = await loadWorkflow(tx, project.id);
    const live = statuses.filter((status) => !status.removed);
    const liveIds = new Set(live.map((status) => status.id));
    // An existing status must be a live one of this workflow; anything else is a new one.
    if (definition.statuses.some((status) => UUID.test(status.id) && !liveIds.has(status.id))) {
      throw new AppError("validation_failed");
    }
    const changes = diffWorkflow(definitionOf(statuses, transitions), definition);

    const counts = await itemCounts(tx, project.id);
    const inDefinition = new Set(definition.statuses.map((status) => status.id));
    const moves = changes.statusesRemoved
      .filter((id) => (counts[id] ?? 0) > 0)
      .map((from) => {
        const to = input.moves[from];
        if (!to || !inDefinition.has(to)) throw new AppError("validation_failed");
        return { from, to };
      });

    const written = await writeDefinition(tx, workflow, live, definition);
    // The board follows in the same version (Phase 7 D4).
    await syncBoardWithWorkflow(tx, project.id, liveIds, written);
    const idOf = new Map(definition.statuses.map((status, index) => [status.id, written.statuses[index].id]));
    const version = workflow.publishedVersion + 1;
    await tx.insert(workflowVersions).values({
      organizationId: workflow.organizationId,
      workflowId: workflow.id,
      version,
      definition: written,
      publishedByUserId: user.id,
    });

    // Items in a status that changed category need a change only if their resolution no longer fits.
    const category = new Map(definition.statuses.map((status) => [status.id, status.category]));
    const [{ misfits }] =
      changes.recategorized.length === 0
        ? [{ misfits: 0 }]
        : await tx
            .select({ misfits: count() })
            .from(workItems)
            .where(
              and(
                eq(workItems.projectId, project.id),
                or(
                  ...changes.recategorized.map((id) =>
                    and(
                      eq(workItems.statusId, id),
                      category.get(id) === "done"
                        ? isNull(workItems.resolutionId)
                        : isNotNull(workItems.resolutionId),
                    ),
                  ),
                ),
              ),
            );
    const affected = moves.reduce((total, move) => total + (counts[move.from] ?? 0), 0) + misfits;
    let jobId: string | null = null;
    if (affected > 0) {
      jobId = await queueJob(tx, statusMoveKinds, {
        organizationId: workflow.organizationId,
        kind: STATUS_MOVE_JOB,
        requestedByUserId: user.id,
        totalCount: affected,
        input: {
          workflowId: workflow.id,
          projectId: project.id,
          version,
          moves: moves.map((move) => ({ from: move.from, to: idOf.get(move.to)! })),
          recategorized: changes.recategorized,
        },
      });
    }
    await tx
      .update(workflows)
      .set({
        publishedVersion: version,
        draft: null,
        draftUpdatedByUserId: null,
        draftUpdatedAt: null,
        ...(jobId && { moveJobId: jobId }),
        version: sql`${workflows.version} + 1`,
      })
      .where(eq(workflows.id, workflow.id));
    await writeAuditEvent(tx, {
      organizationId: workflow.organizationId,
      event: "workflows.published",
      actor: { type: "user", userId: user.id },
      target: { type: "project", id: project.id },
      sbuId: project.sbuId,
      requestId: actor?.requestId,
      details: {
        version,
        statusesAdded: changes.statusesAdded,
        statusesChanged: changes.statusesChanged,
        statusesRemoved: changes.statusesRemoved.length,
        transitionsAdded: changes.transitionsAdded,
        transitionsRemoved: changes.transitionsRemoved,
        jobId,
      },
    });
    await announceProjectChange(tx, { projectId: project.id, change: "workflow" });
    return { version, jobId };
  });
}

/**
 * Starts the last status move again after it failed or was cancelled, for the items still in a
 * removed status (D14). The targets are the ones chosen when publishing.
 */
export async function restartStatusMove(
  database: Database,
  actor: Actor | null,
  input: { projectId: string; expectedVersion: number },
): Promise<{ jobId: string }> {
  return withTransaction(database, async (tx) => {
    const { user, project, workflow } = await lockForChange(tx, actor, input);
    const [last] = workflow.moveJobId
      ? await tx
          .select({ status: backgroundJobs.status, input: backgroundJobs.input, total: backgroundJobs.totalCount })
          .from(backgroundJobs)
          .where(eq(backgroundJobs.id, workflow.moveJobId))
      : [];
    if (!last || !["failed", "cancelled"].includes(last.status)) throw new AppError("conflict");
    const jobInput = statusMoveKinds[STATUS_MOVE_JOB].input.parse(last.input);
    const jobId = await queueJob(tx, statusMoveKinds, {
      organizationId: workflow.organizationId,
      kind: STATUS_MOVE_JOB,
      requestedByUserId: user.id,
      totalCount: last.total ?? undefined,
      input: jobInput,
    });
    await tx
      .update(workflows)
      .set({ moveJobId: jobId, version: sql`${workflows.version} + 1` })
      .where(eq(workflows.id, workflow.id));
    await writeAuditEvent(tx, {
      organizationId: workflow.organizationId,
      event: "workflows.status-move-restarted",
      actor: { type: "user", userId: user.id },
      target: { type: "project", id: project.id },
      sbuId: project.sbuId,
      requestId: actor?.requestId,
      details: { jobId },
    });
    return { jobId };
  });
}
