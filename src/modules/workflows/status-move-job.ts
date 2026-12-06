import { and, asc, eq, inArray, or, sql } from "drizzle-orm";
import { z } from "zod";

import { projects, resolutions, workflowStatuses, workItems } from "@/db/schema";
import type { JobKind } from "@/infrastructure/jobs/job-definitions";
import { writeAuditEvent } from "@/modules/auditing/write-audit-event";
import { announceItemChange } from "@/modules/live-updates/live-events";
import { writeHistory, type HistoryEntry } from "@/modules/work-items/history";

import { DEFAULT_RESOLUTION_RANK, resolutionAfter, STATUS_MOVE_BATCH } from "./workflow-rules";

export const STATUS_MOVE_JOB = "workflows.move-statuses";

const input = z.strictObject({
  workflowId: z.uuid(),
  projectId: z.uuid(),
  version: z.number().int().positive(),
  moves: z.array(z.strictObject({ from: z.uuid(), to: z.uuid() })).max(100),
  recategorized: z.array(z.uuid()).max(100),
});
const result = z.strictObject({
  moved: z.number().int().nonnegative(),
  resolutionsChanged: z.number().int().nonnegative(),
});
/** Totals so far, so the result covers every batch. */
const cursor = result;

type Input = z.infer<typeof input>;
type Cursor = z.infer<typeof cursor>;
type Result = z.infer<typeof result>;

/**
 * Moves items out of removed statuses into the targets the administrator chose, and fixes
 * resolutions where a status changed category (Phase 6 C1, D13, D14). With the transition command,
 * the only writer of an item's status. It skips transition rules, since the administrator chose the
 * target, but locks each item, writes history marked as a workflow change and announces it.
 *
 * Each batch picks the next items that still need a change, so an item moved meanwhile by someone
 * else is skipped and a batch run again repeats nothing.
 */
const moveStatuses: JobKind<Input, Cursor, Result> = {
  input,
  cursor,
  result,
  step: async ({ tx, organizationId, requestedByUserId, input: job, cursor: at }) => {
    const actorUserId = requestedByUserId!;
    const targets = new Map(job.moves.map((move) => [move.from, move.to]));
    const statusIds = [...new Set([...targets.keys(), ...targets.values(), ...job.recategorized])];
    const categories = new Map(
      statusIds.length === 0
        ? []
        : (
            await tx
              .select({ id: workflowStatuses.id, category: workflowStatuses.category })
              .from(workflowStatuses)
              .where(
                and(
                  inArray(workflowStatuses.id, statusIds),
                  eq(workflowStatuses.workflowId, job.workflowId),
                ),
              )
          ).map((row) => [row.id, row.category]),
    );
    const [fallback] = await tx
      .select({ id: resolutions.id })
      .from(resolutions)
      .where(and(eq(resolutions.organizationId, organizationId), eq(resolutions.rank, DEFAULT_RESOLUTION_RANK)));

    const recategorizedDone = job.recategorized.filter((id) => categories.get(id) === "done");
    const recategorizedOpen = job.recategorized.filter((id) => categories.get(id) !== "done");
    const pending = or(
      targets.size > 0 ? inArray(workItems.statusId, [...targets.keys()]) : undefined,
      recategorizedDone.length > 0
        ? and(inArray(workItems.statusId, recategorizedDone), sql`${workItems.resolutionId} is null`)
        : undefined,
      recategorizedOpen.length > 0
        ? and(inArray(workItems.statusId, recategorizedOpen), sql`${workItems.resolutionId} is not null`)
        : undefined,
    );
    const items = pending
      ? await tx
          .select()
          .from(workItems)
          .where(and(eq(workItems.projectId, job.projectId), pending))
          .orderBy(asc(workItems.id))
          .limit(STATUS_MOVE_BATCH)
          .for("no key update")
      : [];

    let moved = at?.moved ?? 0;
    let resolutionsChanged = at?.resolutionsChanged ?? 0;
    for (const item of items) {
      const to = targets.get(item.statusId) ?? item.statusId;
      const category = categories.get(to);
      if (!category) continue;
      const resolutionId = resolutionAfter({
        to: category,
        current: item.resolutionId,
        chosen: null,
        fallback: fallback.id,
      });
      const entries: HistoryEntry[] = [];
      if (to !== item.statusId) {
        entries.push({ field: "status-moved", from: item.statusId, to });
        moved += 1;
      }
      if (resolutionId !== item.resolutionId) {
        entries.push({ field: "resolution", from: item.resolutionId, to: resolutionId });
        resolutionsChanged += 1;
      }
      await tx
        .update(workItems)
        .set({
          statusId: to,
          resolutionId,
          ...(to !== item.statusId && { statusChangedAt: sql`now()` }),
          version: sql`${workItems.version} + 1`,
          updatedAt: sql`now()`,
        })
        .where(eq(workItems.id, item.id));
      // A published workflow moved it, not a person: nobody is told (Phase 13 C5).
      await writeHistory(tx, item, actorUserId, entries, false);
      await announceItemChange(tx, {
        projectId: item.projectId,
        itemId: item.id,
        parentId: item.parentId,
        change: "updated",
      });
    }

    if (items.length === STATUS_MOVE_BATCH) {
      return { processed: items.length, done: false, cursor: { moved, resolutionsChanged } };
    }
    const [project] = await tx
      .select({ sbuId: projects.sbuId })
      .from(projects)
      .where(eq(projects.id, job.projectId));
    await writeAuditEvent(tx, {
      organizationId,
      event: "workflows.status-move-finished",
      actor: { type: "user", userId: actorUserId },
      target: { type: "project", id: job.projectId },
      sbuId: project.sbuId,
      details: { version: job.version, moved, resolutionsChanged },
    });
    return { processed: items.length, done: true, result: { moved, resolutionsChanged } };
  },
};

export const statusMoveKinds = { [STATUS_MOVE_JOB]: moveStatuses };
