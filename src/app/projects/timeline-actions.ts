"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { getDatabase } from "@/db";
import { runCall } from "@/http/run-action";
import { parseTimelineView } from "@/modules/work-items/timeline-rules";
import { getTimelineRow, setItemDates, type DatesResult } from "@/modules/work-items/timeline";

const uuid = z.uuid();
const day = z.string().max(10).nullable();

/**
 * Saves an item's start and due dates together, from a dragged bar or the dates dialog (Phase 9
 * D15). A conflict returns both dates as they are now.
 */
export async function setItemDatesAction(input: {
  itemId: string;
  shown: { startDate: string | null; dueDate: string | null };
  startDate: string | null;
  dueDate: string | null;
}) {
  return runCall<DatesResult>(
    async (actor) => {
      const result = await setItemDates(getDatabase(), actor, {
        itemId: uuid.parse(input.itemId),
        shown: { startDate: day.parse(input.shown.startDate), dueDate: day.parse(input.shown.dueDate) },
        startDate: day.parse(input.startDate),
        dueDate: day.parse(input.dueDate),
      });
      if (result.outcome === "saved") revalidatePath("/", "layout");
      return result;
    },
    { validation_failed: "Use real days, with the start on or before the due date." },
  );
}

/** One timeline row read again after a live update (Phase 9 D21). Null when it isn't shown. */
export async function getTimelineRowAction(input: {
  projectKey: string;
  itemId: string;
  view: { zoom?: string; open?: string; done?: string };
}) {
  return runCall((actor) =>
    getTimelineRow(getDatabase(), actor, {
      projectKey: z.string().regex(/^[A-Z]{2,10}$/).parse(input.projectKey),
      itemId: uuid.parse(input.itemId),
      view: parseTimelineView({
        zoom: z.string().max(10).optional().parse(input.view.zoom),
        open: z.string().max(220).optional().parse(input.view.open),
        done: z.string().max(10).optional().parse(input.view.done),
      }),
    }),
  );
}
