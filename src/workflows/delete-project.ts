import { and, asc, count, desc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { z } from "zod";

import type { Database } from "@/db";
import { backgroundJobs, itemAttachments, projects, sbus, workItems } from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import { defineJobKind } from "@/infrastructure/jobs/job-definitions";
import { queueJob } from "@/infrastructure/jobs/queue-job";
import { withTransaction } from "@/infrastructure/transactions/with-transaction";
import { writeAuditEvent } from "@/modules/auditing/write-audit-event";
import { releaseObjects } from "@/modules/files/stored-objects";
import { requirePermission, type Actor } from "@/modules/permissions/authorize";
import { PURGE_BATCH } from "@/modules/projects/lifecycle-rules";
import { uuidArray } from "@/modules/work-items/trash";

export const DELETE_PROJECT_JOB = "projects.delete";

const input = z.strictObject({ projectId: z.uuid(), key: z.string().regex(/^[A-Z]{2,10}$/) });
const result = z.strictObject({ items: z.number().int().nonnegative() });

/**
 * Deletes an archived project and everything in it, a batch of items at a time, without reading any
 * of it (1.6, Phase 18 C3, D5). Each batch commits with the cursor, so a crash repeats nothing and
 * skips nothing; the last step removes the project's own rows. Stored files go through the outbox.
 * The audit row holds the project's ID and key and the number of items, never their content.
 */
const deleteProjectKind = defineJobKind({
  input,
  cursor: result,
  result,
  step: async ({ tx, organizationId, requestedByUserId, input: job, cursor }) => {
    const [project] = await tx
      .select({ id: projects.id, sbuId: projects.sbuId, archivedAt: projects.archivedAt })
      .from(projects)
      .where(and(eq(projects.id, job.projectId), eq(projects.organizationId, organizationId)))
      .for("no key update");
    // Restored meanwhile, or already gone: nothing to do.
    if (!project?.archivedAt) return { processed: 0, done: true, result: { items: cursor?.items ?? 0 } };

    const items = await tx
      .select({ id: workItems.id })
      .from(workItems)
      .where(eq(workItems.projectId, project.id))
      .orderBy(asc(workItems.number))
      .limit(PURGE_BATCH)
      .for("update");
    const total = (cursor?.items ?? 0) + items.length;
    if (items.length > 0) {
      const ids = items.map((item) => item.id);
      const objects = await tx
        .select({ id: itemAttachments.storedObjectId })
        .from(itemAttachments)
        .where(and(inArray(itemAttachments.itemId, ids), isNotNull(itemAttachments.storedObjectId)));
      await tx.execute(sql`select purge_project_items(${job.projectId}::uuid, ${uuidArray(ids)})`);
      await releaseObjects(
        tx,
        objects.flatMap((object) => (object.id ? [object.id] : [])),
      );
      return { processed: items.length, done: false, cursor: { items: total } };
    }
    await tx.execute(sql`select purge_project(${job.projectId}::uuid)`);
    await writeAuditEvent(tx, {
      organizationId,
      actor: requestedByUserId ? { type: "user", userId: requestedByUserId } : { type: "system" },
      target: { type: "project", id: job.projectId },
      sbuId: project.sbuId,
      event: "projects.deleted",
      details: { key: job.key, items: cursor?.items ?? 0 },
    });
    return { processed: 0, done: true, result: { items: cursor?.items ?? 0 } };
  },
});

export const deleteProjectJobKinds = { [DELETE_PROJECT_JOB]: deleteProjectKind };

/** An archived project as an organization admin sees it: no item, no name of any item (C3). */
export type ArchivedProjectSummary = {
  id: string;
  key: string;
  name: string;
  sbuName: string;
  archivedAt: Date;
  items: number;
  deleting: boolean;
};

/**
 * The organization's archived projects, for the organization admin who may delete them. Shows each
 * project's key, name, SBU and the number of items it holds, nothing about the items. Needs
 * "delete projects", which grants no access to any project.
 */
export async function listArchivedProjects(database: Database, actor: Actor | null): Promise<ArchivedProjectSummary[]> {
  return withTransaction(database, async (tx) => {
    const user = await requirePermission(tx, actor, "projects.delete");
    const rows = await tx
      .select({
        id: projects.id,
        key: projects.key,
        name: projects.name,
        sbuName: sbus.name,
        archivedAt: projects.archivedAt,
        items: sql<number>`(select count(*)::int from work_items w where w.project_id = ${projects.id})`,
        deleting: sql<boolean>`exists (
          select 1 from background_jobs j
          where j.kind = ${DELETE_PROJECT_JOB} and j.status in ('queued', 'running')
            and j.input->>'projectId' = ${projects.id}::text
        )`,
      })
      .from(projects)
      .innerJoin(sbus, eq(sbus.id, projects.sbuId))
      .where(and(eq(projects.organizationId, user.organizationId), isNotNull(projects.archivedAt)))
      .orderBy(desc(projects.archivedAt), asc(projects.key));
    return rows.map((row) => ({ ...row, archivedAt: row.archivedAt! }));
  });
}

/**
 * Starts deleting an archived project for good (1.6, D5). Only for someone who may delete projects;
 * they type the key. The project must be archived, and is deleted by a background job. Asking again
 * while the job waits or runs changes nothing.
 */
export async function deleteProject(
  database: Database,
  actor: Actor | null,
  request: { projectId: string; confirmKey: string },
): Promise<{ jobId: string }> {
  return withTransaction(database, async (tx) => {
    const user = await requirePermission(tx, actor, "projects.delete");
    const [project] = await tx
      .select({ id: projects.id, key: projects.key, archivedAt: projects.archivedAt })
      .from(projects)
      .where(and(eq(projects.id, request.projectId), eq(projects.organizationId, user.organizationId)))
      .for("no key update");
    if (!project) throw new AppError("not_found");
    if (!project.archivedAt) throw new AppError("not_possible");
    if (request.confirmKey.trim().toUpperCase() !== project.key) throw new AppError("validation_failed");
    const [waiting] = await tx
      .select({ id: backgroundJobs.id })
      .from(backgroundJobs)
      .where(
        and(
          eq(backgroundJobs.kind, DELETE_PROJECT_JOB),
          inArray(backgroundJobs.status, ["queued", "running"]),
          sql`${backgroundJobs.input}->>'projectId' = ${project.id}`,
        ),
      );
    if (waiting) return { jobId: waiting.id };
    const [{ items }] = await tx.select({ items: count() }).from(workItems).where(eq(workItems.projectId, project.id));
    const jobId = await queueJob(tx, deleteProjectJobKinds, {
      organizationId: user.organizationId,
      kind: DELETE_PROJECT_JOB,
      input: { projectId: project.id, key: project.key },
      requestedByUserId: user.id,
      totalCount: items,
    });
    return { jobId };
  });
}
