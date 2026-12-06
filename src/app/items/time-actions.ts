"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { getDatabase } from "@/db";
import { runCall } from "@/http/run-action";
import { MAX_MINUTES } from "@/modules/time-tracking/time-rules";
import {
  correctWorkLog,
  logWork,
  setOriginalEstimate,
  setRemainingTime,
  type TimeFieldResult,
} from "@/modules/time-tracking/work-logs";

const uuid = z.uuid();
const minutes = z.number().int().min(0).max(MAX_MINUTES).nullable();

function refresh(): void {
  revalidatePath("/", "layout");
}

const logMessages = {
  validation_failed:
    "Check the work log: a time from 1 minute to 999 hours, a day from 2000 until today, and a note of up to 1,000 characters.",
  forbidden: "You can't log work on this item.",
  not_found: "This work log was already corrected or removed, or you can no longer see the item.",
  conflict: "Someone else corrected this work log first. The current logs are shown now.",
};

/** Logs time (9.5, Phase 12 D14, D17). The form's key makes a retry safe. */
export async function logWorkAction(input: {
  itemId: string;
  workDate: string;
  minutes: number;
  note: string;
  remaining: { kind: "reduce" } | { kind: "set"; minutes: number } | { kind: "leave" };
  requestKey: string;
}) {
  return runCall(async (actor) => {
    const result = await logWork(getDatabase(), actor, {
      itemId: uuid.parse(input.itemId),
      workDate: String(input.workDate),
      minutes: Number(input.minutes),
      note: String(input.note),
      remaining: input.remaining,
      requestKey: String(input.requestKey),
    });
    refresh();
    return result;
  }, logMessages);
}

/** Corrects or removes a log (C4, D15). */
export async function correctWorkLogAction(input: {
  logId: string;
  replacement: { workDate: string; minutes: number; note: string } | null;
}) {
  return runCall(
    async (actor) => {
      const result = await correctWorkLog(getDatabase(), actor, {
        logId: uuid.parse(input.logId),
        replacement: input.replacement
          ? {
              workDate: String(input.replacement.workDate),
              minutes: Number(input.replacement.minutes),
              note: String(input.replacement.note),
            }
          : null,
      });
      refresh();
      return result;
    },
    { ...logMessages, forbidden: "You can correct only your own work logs, unless you administer the project." },
  );
}

const fieldMessages = {
  validation_failed: "Use a time from 0 minutes to 999 hours, such as 2h, 45m or 1h 30m.",
};

/** Sets or empties the remaining time (D17); a change elsewhere returns the current value. */
export async function setRemainingTimeAction(input: { itemId: string; shown: number | null; minutes: number | null }) {
  return runCall<TimeFieldResult>(async (actor) => {
    const result = await setRemainingTime(getDatabase(), actor, {
      itemId: uuid.parse(input.itemId),
      shown: minutes.parse(input.shown),
      minutes: minutes.parse(input.minutes),
    });
    if (result.outcome === "saved") refresh();
    return result;
  }, fieldMessages);
}

/** Sets a points project's original estimate (C2, D18). */
export async function setOriginalEstimateAction(input: {
  itemId: string;
  shown: number | null;
  minutes: number | null;
}) {
  return runCall<TimeFieldResult>(async (actor) => {
    const result = await setOriginalEstimate(getDatabase(), actor, {
      itemId: uuid.parse(input.itemId),
      shown: minutes.parse(input.shown),
      minutes: minutes.parse(input.minutes),
    });
    if (result.outcome === "saved") refresh();
    return result;
  }, fieldMessages);
}
