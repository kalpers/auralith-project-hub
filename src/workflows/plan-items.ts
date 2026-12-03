import { and, eq, inArray, sql } from "drizzle-orm";

import type { Database } from "@/db";
import { boards, itemTypes, sprints, workItems } from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import type { JsonValue } from "@/infrastructure/idempotency/request-hash";
import { runIdempotent } from "@/infrastructure/idempotency/run-idempotent";
import { withTransaction } from "@/infrastructure/transactions/with-transaction";
import {
  BoardChangedError,
  isRankCollision,
  lockRanks,
  placeItem,
  type CardPosition,
} from "@/modules/boards/item-ranks";
import { announceItemChange } from "@/modules/live-updates/live-events";
import { requireUser, type Actor } from "@/modules/permissions/authorize";
import { requireItemPermission, type AuthorizedItem } from "@/modules/permissions/item-access";
import { MAX_PLAN_ITEMS } from "@/modules/sprints/sprint-rules";
import { lockSprintForPlanning } from "@/modules/sprints/sprints";
import { writeHistoryForItems } from "@/modules/work-items/history";

export type PlanItemsInput = {
  /** In the order they should end up, when placed. */
  itemIds: string[];
  /** The planned or active sprint they go into, or null for the backlog. */
  sprintId: string | null;
  /** Next to which visible row the first goes, the others after it; null keeps their places. */
  position: CardPosition | null;
  requestKey: string;
};

/**
 * Moves items between the backlog and sprints, and ranks them (5.1, Phase 8 D4, D10), in one
 * transaction with one idempotency key. Each item needs "edit items"; one refusal refuses the whole
 * move. Only standard items other than epics go into sprints; subtasks follow their parent (D2). In
 * a Kanban backlog it only ranks (D17). Missing and hidden items are both not found.
 *
 * Locks: the project's ranks, then the sprint, then the items, as completing a sprint takes them.
 */
export async function planItems(
  database: Database,
  actor: Actor | null,
  input: PlanItemsInput,
): Promise<{ itemId: string }> {
  const ids = input.itemIds;
  if (ids.length === 0 || ids.length > MAX_PLAN_ITEMS || new Set(ids).size !== ids.length) {
    throw new AppError("validation_failed");
  }
  try {
    return await withTransaction(database, async (tx) => {
      const user = await requireUser(tx, actor);
      const [found] = await tx
        .select({ projectId: workItems.projectId })
        .from(workItems)
        .where(and(eq(workItems.id, ids[0]), eq(workItems.organizationId, user.organizationId)));
      if (!found) throw new AppError("not_found");
      await lockRanks(tx, found.projectId, "shared");
      // The sprint before any item, so its count holds until this commits (D3).
      if (input.sprintId) {
        await tx
          .select({ id: sprints.id })
          .from(sprints)
          .where(and(eq(sprints.id, input.sprintId), eq(sprints.projectId, found.projectId)))
          .for("update");
      }

      const { requestKey, ...request } = input;
      const authorized: AuthorizedItem[] = [];
      return runIdempotent(tx, {
        organizationId: user.organizationId,
        actorUserId: user.id,
        operation: "sprints.plan-items",
        key: requestKey,
        input: request as unknown as JsonValue,
        authorize: async () => {
          // Locked in one order, so two plans of the same items take turns.
          for (const id of [...ids].sort()) {
            authorized.push(await requireItemPermission(tx, actor, { id }, "items.edit", { lock: true }));
          }
        },
        execute: async () => {
          const project = authorized[0].project;
          if (authorized.some((entry) => entry.project.id !== project.id)) throw new AppError("validation_failed");
          const types = await tx
            .select({ id: workItems.id, builtIn: itemTypes.builtIn, level: itemTypes.level })
            .from(workItems)
            .innerJoin(itemTypes, eq(itemTypes.id, workItems.itemTypeId))
            .where(inArray(workItems.id, ids));
          if (types.some((type) => type.builtIn === "epic")) throw new AppError("validation_failed");

          if (project.template !== "scrum") {
            // A Kanban backlog ranks its items; it has no sprints (D17).
            const [board] = await tx.select().from(boards).where(eq(boards.projectId, project.id));
            if (!board?.backlogEnabled || input.sprintId !== null || input.position === null) {
              throw new AppError("validation_failed");
            }
          } else if (types.some((type) => type.level !== "standard")) {
            throw new AppError("validation_failed");
          }

          // Which items change sprint: into the target, or out of a planned or active one. A Done
          // item left in a completed sprint keeps it as its record (D2).
          const current = new Map(authorized.map(({ item }) => [item.id, item.sprintId]));
          const currentIds = [...new Set([...current.values()].filter((id): id is string => id !== null))];
          const states = new Map(
            currentIds.length === 0
              ? []
              : (
                  await tx
                    .select({ id: sprints.id, state: sprints.state, deletedAt: sprints.deletedAt })
                    .from(sprints)
                    .where(inArray(sprints.id, currentIds))
                ).map((row) => [row.id, row.state]),
          );
          const changing = authorized.filter(({ item }) =>
            input.sprintId === null
              ? item.sprintId !== null && states.get(item.sprintId) !== "completed"
              : item.sprintId !== input.sprintId,
          );
          if (input.sprintId !== null) {
            await lockSprintForPlanning(tx, project.id, input.sprintId, changing.length);
          }
          if (changing.length > 0) {
            await tx
              .update(workItems)
              .set({ sprintId: input.sprintId, version: sql`${workItems.version} + 1`, updatedAt: sql`now()` })
              .where(inArray(workItems.id, changing.map(({ item }) => item.id)));
            await writeHistoryForItems(
              tx,
              changing.map(({ item }) => item),
              user.id,
              (item) => ({ field: "sprint", from: current.get(item.id) ?? null, to: input.sprintId }),
            );
          }

          if (input.position) {
            const byId = new Map(authorized.map(({ item }) => [item.id, item]));
            let position: CardPosition = input.position;
            for (const id of ids) {
              await placeItem(tx, byId.get(id)!, position, user.id);
              position = { afterItemId: id };
            }
          }
          for (const { item } of authorized) {
            await announceItemChange(tx, {
              projectId: item.projectId,
              itemId: item.id,
              parentId: item.parentId,
              change: "updated",
            });
          }
          return { itemId: ids[0] };
        },
      });
    });
  } catch (error) {
    if (isRankCollision(error)) throw new BoardChangedError();
    throw error;
  }
}
