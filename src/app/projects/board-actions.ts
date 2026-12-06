"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { getDatabase } from "@/db";
import { runCall } from "@/http/run-action";
import { refusalMessage } from "@/http/transition-messages";
import { parseBoardView } from "@/modules/boards/board-rules";
import { getBoardCard, saveBoardSettings } from "@/modules/boards/boards";
import { BoardChangedError } from "@/modules/boards/item-ranks";
import { moveCard } from "@/workflows/move-card";
import { TransitionRefusedError } from "@/workflows/transition-item";

const uuid = z.uuid();
const position = z
  .union([z.strictObject({ afterItemId: uuid }), z.strictObject({ beforeItemId: uuid })])
  .nullable();

function refresh(): void {
  revalidatePath("/", "layout");
}

export type MoveCardResult =
  | { outcome: "moved" }
  | { outcome: "refused"; message: string; reload: boolean };

const BOARD_CHANGED = "The board changed while you were moving the card. It shows the latest now; try again.";

/**
 * A card dropped on the board or moved from its menu (4.2, 4.8, Phase 7 D10 to D13). A refusal
 * says why, as the item screen would, and the card goes back.
 */
export async function moveCardAction(input: {
  itemId: string;
  shownStatusId: string;
  toStatusId: string | null;
  position: unknown;
  requestKey: string;
}) {
  return runCall<MoveCardResult>(async (actor) => {
    try {
      await moveCard(getDatabase(), actor, {
        itemId: uuid.parse(input.itemId),
        shownStatusId: uuid.parse(input.shownStatusId),
        toStatusId: input.toStatusId === null ? null : uuid.parse(input.toStatusId),
        position: position.parse(input.position),
        requestKey: uuid.parse(input.requestKey),
      });
    } catch (error) {
      if (error instanceof BoardChangedError) {
        refresh();
        return { outcome: "refused", message: BOARD_CHANGED, reload: true };
      }
      if (error instanceof TransitionRefusedError) {
        return {
          outcome: "refused",
          message: refusalMessage(error),
          reload: error.refusal.reason === "stale",
        };
      }
      throw error;
    }
    refresh();
    return { outcome: "moved" };
  });
}

/** Saves the board's columns, statuses, limits and Done cutoff (Phase 7 D5 to D7). */
export async function saveBoardSettingsAction(input: { projectId: string; version: number; settings: unknown }) {
  return runCall(
    async (actor) => {
      const result = await saveBoardSettings(getDatabase(), actor, {
        projectId: uuid.parse(input.projectId),
        expectedVersion: z.number().int().positive().parse(input.version),
        settings: input.settings,
      });
      refresh();
      return result;
    },
    {
      conflict: "The board or its workflow was changed elsewhere. Reload to see the latest version.",
      validation_failed: "Check the columns: each needs its own name, and limits are 1 to 999.",
    },
  );
}

/** One card read again after a live update (Phase 8 D23). Null when it isn't on this reader's board. */
export async function getBoardCardAction(input: {
  projectKey: string;
  itemId: string;
  view: { filter?: string; saved?: string; cards?: string };
}) {
  return runCall((actor) => {
    const view = parseBoardView({
      filter: z.string().max(100).optional().parse(input.view.filter),
      saved: z.string().max(300).optional().parse(input.view.saved),
      cards: z.string().max(5).optional().parse(input.view.cards),
    });
    return getBoardCard(getDatabase(), actor, {
      projectKey: z.string().regex(/^[A-Z]{2,10}$/).parse(input.projectKey),
      itemId: uuid.parse(input.itemId),
      filters: view.filters,
      saved: view.saved,
      cards: view.cards,
    });
  });
}
