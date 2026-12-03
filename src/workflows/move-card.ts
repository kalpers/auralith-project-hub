import { and, eq } from "drizzle-orm";

import type { Database } from "@/db";
import { workItems } from "@/db/schema";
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

import { applyTransition, TransitionRefusedError } from "./transition-item";

export type MoveCardInput = {
  itemId: string;
  /** The status the board showed; if it has changed, nothing moves (D10). */
  shownStatusId: string;
  /** The status chosen for the drop, or null to stay in this status and only change place. */
  toStatusId: string | null;
  /** Next to which visible card; null keeps its place in the order. */
  position: CardPosition | null;
  requestKey: string;
};

/**
 * A card dropped on the board (4.2, Phase 7 D10 to D12), in one transaction with one idempotency
 * key: the transition command's own checks and writes when the status changes, then the card's
 * place in the order. A refused transition or a taken gap rolls both back. Placing needs "edit
 * items"; without it the card changes status and keeps its place. Missing and hidden items are both
 * not found.
 */
export async function moveCard(
  database: Database,
  actor: Actor | null,
  input: MoveCardInput,
): Promise<{ itemId: string }> {
  try {
    return await withTransaction(database, async (tx) => {
      const user = await requireUser(tx, actor);
      // The project's rank lock comes before any row lock (D16).
      const [found] = await tx
        .select({ projectId: workItems.projectId })
        .from(workItems)
        .where(and(eq(workItems.id, input.itemId), eq(workItems.organizationId, user.organizationId)));
      if (!found) throw new AppError("not_found");
      await lockRanks(tx, found.projectId, "shared");

      const { requestKey, ...request } = input;
      const moving = input.toStatusId !== null && input.toStatusId !== input.shownStatusId;
      let authorized: AuthorizedItem | undefined;
      return runIdempotent(tx, {
        organizationId: user.organizationId,
        actorUserId: user.id,
        operation: "boards.move-card",
        key: requestKey,
        input: request as unknown as JsonValue,
        authorize: async () => {
          authorized = await requireItemPermission(
            tx,
            actor,
            { id: input.itemId },
            moving ? "items.transition" : "items.edit",
            { lock: true },
          );
        },
        execute: async () => {
          const { item, permissions } = authorized!;
          if (moving) {
            await applyTransition(tx, authorized!, {
              shownStatusId: input.shownStatusId,
              toStatusId: input.toStatusId!,
              // Done gets the default resolution (Phase 6 D10).
              resolutionId: null,
            });
          } else if (item.statusId !== input.shownStatusId) {
            throw new TransitionRefusedError({ reason: "stale", currentStatusId: item.statusId });
          }
          if (input.position && permissions.has("items.edit")) {
            await placeItem(tx, item, input.position, user.id);
            // A transition has announced the item already.
            if (!moving) {
              await announceItemChange(tx, {
                projectId: item.projectId,
                itemId: item.id,
                parentId: item.parentId,
                change: "updated",
              });
            }
          }
          return { itemId: item.id };
        },
      });
    });
  } catch (error) {
    if (isRankCollision(error)) throw new BoardChangedError();
    throw error;
  }
}
