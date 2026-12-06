import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";

import type { Database } from "@/db";
import { projects, sprints, workflowStatuses, workItems } from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import type { JsonValue } from "@/infrastructure/idempotency/request-hash";
import { runIdempotent } from "@/infrastructure/idempotency/run-idempotent";
import { withTransaction } from "@/infrastructure/transactions/with-transaction";
import { writeAuditEvent } from "@/modules/auditing/write-audit-event";
import { announceProjectChange } from "@/modules/live-updates/live-events";
import { requireUser, type Actor } from "@/modules/permissions/authorize";
import { normalizeSprintName } from "@/modules/sprints/sprint-rules";
import {
  insertPlannedSprint,
  lockSprintForPlanning,
  requireSprint,
  sprintAssignees,
  SprintRefusedError,
} from "@/modules/sprints/sprints";
import { announceSprint } from "@/modules/notifications/notification-events";
import { writeHistoryForItems } from "@/modules/work-items/history";

/** Where unfinished items go (5.4, Phase 8 D6). */
export type CompletionTarget =
  | { kind: "backlog" }
  | { kind: "sprint"; sprintId: string }
  | { kind: "new"; name: string | null };

export type CompleteSprintInput = {
  sprintId: string;
  expectedVersion: number;
  destination: CompletionTarget;
  requestKey: string;
};

/**
 * Completes the active sprint (5.4, Phase 8 D6), with "manage sprints", in one transaction with one
 * idempotency key. Items not in a Done status go to the backlog, to a planned sprint, or to a new
 * sprint made here, each keeping its rank and getting a history row. Hidden items go with the
 * visible ones (C2). Done items stay, so the sprint keeps its record. Subtasks follow their parent.
 *
 * Locks: the sprint, then the one items go to, then the project row for a new sprint, then the items.
 */
export async function completeSprint(
  database: Database,
  actor: Actor | null,
  input: CompleteSprintInput,
): Promise<{ sprintId: string; nextSprintId?: string }> {
  return withTransaction(database, async (tx) => {
    const user = await requireUser(tx, actor);
    const { requestKey, ...request } = input;
    let authorized: Awaited<ReturnType<typeof requireSprint>> | undefined;
    return runIdempotent<{ sprintId: string; nextSprintId?: string }>(tx, {
      organizationId: user.organizationId,
      actorUserId: user.id,
      operation: "sprints.complete",
      key: requestKey,
      input: request as unknown as JsonValue,
      authorize: async () => {
        authorized = await requireSprint(tx, actor, input.sprintId, "sprints.manage", { lock: true });
      },
      execute: async () => {
        const { project, sprint } = authorized!;
        if (sprint.state !== "active") throw new SprintRefusedError("not-active");
        if (sprint.version !== input.expectedVersion) throw new AppError("conflict");
        const { destination } = input;
        // Before anything moves, so people whose items leave it hear of it too (Phase 13 C1).
        const assignees = await sprintAssignees(tx, sprint.id);

        const unfinished = await tx
          .select({ id: workItems.id, organizationId: workItems.organizationId, projectId: workItems.projectId })
          .from(workItems)
          .innerJoin(workflowStatuses, eq(workflowStatuses.id, workItems.statusId))
          .where(and(eq(workItems.sprintId, sprint.id), ne(workflowStatuses.category, "done")))
          .orderBy(asc(workItems.id));

        let targetId: string | null = null;
        if (destination.kind === "sprint") {
          if (destination.sprintId === sprint.id) throw new AppError("validation_failed");
          const target = await lockSprintForPlanning(tx, project.id, destination.sprintId, unfinished.length);
          if (target.state !== "planned") throw new AppError("validation_failed");
          targetId = target.id;
        } else if (destination.kind === "new") {
          const name =
            destination.name === null || destination.name.trim() === "" ? null : normalizeSprintName(destination.name);
          if (destination.name !== null && destination.name.trim() !== "" && !name) {
            throw new AppError("validation_failed");
          }
          await tx.select({ id: projects.id }).from(projects).where(eq(projects.id, project.id)).for("no key update");
          targetId = (await insertPlannedSprint(tx, project, { name, first: true })).id;
        }

        if (unfinished.length > 0) {
          const ids = unfinished.map((item) => item.id);
          await tx
            .select({ id: workItems.id })
            .from(workItems)
            .where(inArray(workItems.id, ids))
            .orderBy(asc(workItems.id))
            .for("no key update");
          // Only those still in the sprint and unfinished, in case one changed while waiting.
          const moved = await tx
            .update(workItems)
            .set({ sprintId: targetId, version: sql`${workItems.version} + 1`, updatedAt: sql`now()` })
            .where(
              and(
                inArray(workItems.id, ids),
                eq(workItems.sprintId, sprint.id),
                sql`${workItems.statusId} in (select s.id from workflow_statuses s where s.category <> 'done')`,
              ),
            )
            .returning({ id: workItems.id });
          const movedIds = new Set(moved.map((row) => row.id));
          await writeHistoryForItems(
            tx,
            unfinished.filter((item) => movedIds.has(item.id)),
            user.id,
            () => ({ field: "sprint", from: sprint.id, to: targetId }),
          );
          unfinished.splice(0, unfinished.length, ...unfinished.filter((item) => movedIds.has(item.id)));
        }

        await tx
          .update(sprints)
          .set({ state: "completed", completedAt: sql`now()`, version: sql`${sprints.version} + 1` })
          .where(eq(sprints.id, sprint.id));
        await writeAuditEvent(tx, {
          organizationId: project.organizationId,
          event: "sprints.completed",
          actor: { type: "user", userId: user.id },
          target: { type: "sprint", id: sprint.id },
          sbuId: project.sbuId,
          requestId: actor?.requestId,
          details: { itemsMoved: unfinished.length, destination: destination.kind, nextSprintId: targetId },
        });
        await announceProjectChange(tx, { projectId: project.id, change: "sprint" });
        // One notice for its assignees; the items moved tell nobody of their own (C1, C5).
        await announceSprint(tx, project, { sprintId: sprint.id, change: "completed", actorUserId: user.id, assignees });
        return targetId ? { sprintId: sprint.id, nextSprintId: targetId } : { sprintId: sprint.id };
      },
    });
  });
}
