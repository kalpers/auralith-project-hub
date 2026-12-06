import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";

import type { Database } from "@/db";
import { projectVersions, workItems, workItemVersions } from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import type { JsonValue } from "@/infrastructure/idempotency/request-hash";
import { runIdempotent } from "@/infrastructure/idempotency/run-idempotent";
import { defineJobKind } from "@/infrastructure/jobs/job-definitions";
import { queueJob } from "@/infrastructure/jobs/queue-job";
import { withTransaction } from "@/infrastructure/transactions/with-transaction";
import { writeAuditEvent } from "@/modules/auditing/write-audit-event";
import { announceItemChange, announceProjectChange } from "@/modules/live-updates/live-events";
import { requireUser, type Actor } from "@/modules/permissions/authorize";
import { itemListIds } from "@/modules/releases/item-releases";
import { changedIds, validVersionDates, VERSION_MOVE_BATCH } from "@/modules/releases/release-rules";
import { ReleaseRefusedError, requireVersion, runningMove, VERSION_MOVE_JOB } from "@/modules/releases/releases";
import { writeHistory } from "@/modules/work-items/history";
import { normalizeDueDate } from "@/modules/work-items/item-rules";

/** Items not in a Done status: what 13.3 calls unfinished. */
const unfinished = sql`${workItems.statusId} in (select s.id from workflow_statuses s where s.category <> 'done')`;

const moveInput = z.strictObject({
  versionId: z.uuid(),
  targetVersionId: z.uuid(),
  projectId: z.uuid(),
});
const moveResult = z.strictObject({ moved: z.number().int().nonnegative() });

/**
 * Moves a released version's unfinished items to the version chosen (13.3, C2, D15): each batch
 * takes the next items still unfinished and still with the released version as a fix version, so
 * one finished or changed meanwhile is left alone and a batch run again repeats nothing. Hidden
 * items move with visible ones (C2). Each gets a history row by the person who released, and tells
 * nobody (C1). Affects versions are untouched.
 */
const moveUnfinished = defineJobKind({
  input: moveInput,
  cursor: moveResult,
  result: moveResult,
  step: async ({ tx, requestedByUserId, input, cursor }) => {
    const items = await tx
      .select({
        id: workItems.id,
        organizationId: workItems.organizationId,
        projectId: workItems.projectId,
        parentId: workItems.parentId,
      })
      .from(workItems)
      .where(
        and(
          eq(workItems.projectId, input.projectId),
          sql`${workItems.id} in (select v.item_id from work_item_versions v where v.version_id = ${input.versionId} and v.kind = 'fix')`,
          unfinished,
        ),
      )
      .orderBy(asc(workItems.id))
      .limit(VERSION_MOVE_BATCH)
      .for("no key update");
    let moved = cursor?.moved ?? 0;
    for (const item of items) {
      const current = await itemListIds(tx, item.id, "fixVersions");
      const next = changedIds(current, [input.targetVersionId], [input.versionId]);
      await tx
        .delete(workItemVersions)
        .where(
          and(
            eq(workItemVersions.itemId, item.id),
            eq(workItemVersions.kind, "fix"),
            eq(workItemVersions.versionId, input.versionId),
          ),
        );
      await tx
        .insert(workItemVersions)
        .values({ itemId: item.id, versionId: input.targetVersionId, kind: "fix" })
        .onConflictDoNothing();
      await tx
        .update(workItems)
        .set({ version: sql`${workItems.version} + 1`, updatedAt: sql`now()` })
        .where(eq(workItems.id, item.id));
      await writeHistory(tx, item, requestedByUserId!, [{ field: "fixVersions", from: current, to: next }], false);
      await announceItemChange(tx, {
        projectId: item.projectId,
        itemId: item.id,
        parentId: item.parentId,
        change: "updated",
      });
      moved += 1;
    }
    if (items.length === VERSION_MOVE_BATCH) {
      return { processed: items.length, done: false, cursor: { moved } };
    }
    // Open version screens see the move end.
    await announceProjectChange(tx, { projectId: input.projectId, change: "versions" });
    return { processed: items.length, done: true, result: { moved } };
  },
});

export const releaseJobKinds = { [VERSION_MOVE_JOB]: moveUnfinished };

export type ReleaseVersionInput = {
  versionId: string;
  expectedVersion: number;
  /** The day it is released; the planned day or today on the dialog (D14). */
  releaseDate: string;
  /** An unreleased version for the unfinished items, or null to leave them (13.3). */
  moveTo: string | null;
  requestKey: string;
};

/**
 * Releases a version (13.3, D14), with `releases.manage`, the version's `version` and an
 * idempotency key (`README.md` 7.5). It is released at once; when its unfinished items are to move,
 * a job moves them afterwards in batches (C2). Locks: the version, then the one items go to.
 */
export async function releaseVersion(
  database: Database,
  actor: Actor | null,
  input: ReleaseVersionInput,
): Promise<{ versionId: string; jobId?: string }> {
  return withTransaction(database, async (tx) => {
    const user = await requireUser(tx, actor);
    const { requestKey, ...request } = input;
    let authorized: Awaited<ReturnType<typeof requireVersion>> | undefined;
    return runIdempotent<{ versionId: string; jobId?: string }>(tx, {
      organizationId: user.organizationId,
      actorUserId: user.id,
      operation: "versions.release",
      key: requestKey,
      input: request as unknown as JsonValue,
      authorize: async () => {
        authorized = await requireVersion(tx, actor, input.versionId, "releases.manage", { lock: true });
      },
      execute: async () => {
        const { project, version } = authorized!;
        if (version.state !== "unreleased") throw new ReleaseRefusedError("state");
        if (version.version !== input.expectedVersion) throw new AppError("conflict");
        const releaseDate = normalizeDueDate(input.releaseDate);
        if (!releaseDate || !validVersionDates(version.startDate, releaseDate)) throw new AppError("validation_failed");
        // Items still moving into it would be left behind (C2).
        if (await runningMove(tx, version.id)) throw new ReleaseRefusedError("busy");

        let jobId: string | null = null;
        if (input.moveTo) {
          if (input.moveTo === version.id) throw new AppError("validation_failed");
          const [target] = await tx
            .select({ id: projectVersions.id, state: projectVersions.state, deletedAt: projectVersions.deletedAt })
            .from(projectVersions)
            .where(and(eq(projectVersions.id, input.moveTo), eq(projectVersions.projectId, project.id)))
            .for("update");
          if (!target || target.deletedAt !== null || target.state !== "unreleased") {
            throw new AppError("validation_failed");
          }
          // Hidden items count too; the job moves them all, and no one is told how many (C2).
          const [waiting] = await tx
            .select({ id: workItems.id })
            .from(workItems)
            .where(
              and(
                inArray(
                  workItems.id,
                  tx
                    .select({ id: workItemVersions.itemId })
                    .from(workItemVersions)
                    .where(and(eq(workItemVersions.versionId, version.id), eq(workItemVersions.kind, "fix"))),
                ),
                unfinished,
              ),
            )
            .limit(1);
          if (waiting) {
            jobId = await queueJob(tx, releaseJobKinds, {
              organizationId: project.organizationId,
              kind: VERSION_MOVE_JOB,
              input: { versionId: version.id, targetVersionId: target.id, projectId: project.id },
              requestedByUserId: user.id,
            });
          }
        }

        await tx
          .update(projectVersions)
          .set({
            state: "released",
            releasedAt: sql`now()`,
            releaseDate,
            version: sql`${projectVersions.version} + 1`,
          })
          .where(eq(projectVersions.id, version.id));
        await writeAuditEvent(tx, {
          organizationId: project.organizationId,
          event: "versions.released",
          actor: { type: "user", userId: user.id },
          target: { type: "version", id: version.id },
          sbuId: project.sbuId,
          requestId: actor?.requestId,
          details: { moveTo: input.moveTo, jobId },
        });
        await announceProjectChange(tx, { projectId: project.id, change: "versions" });
        return jobId ? { versionId: version.id, jobId } : { versionId: version.id };
      },
    });
  });
}
