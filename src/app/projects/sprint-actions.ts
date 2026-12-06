"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { getDatabase } from "@/db";
import { runCall } from "@/http/run-action";
import { BoardChangedError } from "@/modules/boards/item-ranks";
import { MAX_PLAN_ITEMS, parseBacklogView } from "@/modules/sprints/sprint-rules";
import {
  createSprint,
  deleteSprint,
  getBacklogRow,
  moveSprint,
  SprintRefusedError,
  startSprint,
  updateSprint,
  type SprintRefusal,
} from "@/modules/sprints/sprints";
import { createItem } from "@/modules/work-items/work-items";
import { completeSprint } from "@/workflows/complete-sprint";
import { planItems } from "@/workflows/plan-items";

const uuid = z.uuid();
const version = z.number().int().positive();
const day = z.string().max(10).nullable();
const details = z.strictObject({
  name: z.string().max(400),
  goal: z.string().max(2000),
  startDate: day,
  endDate: day,
});
const position = z
  .union([z.strictObject({ afterItemId: uuid }), z.strictObject({ beforeItemId: uuid })])
  .nullable();

function refresh(): void {
  revalidatePath("/", "layout");
}

const REFUSALS: Record<SprintRefusal, string> = {
  "planned-limit": "A project can plan up to 20 sprints ahead. Start or delete one first.",
  "active-exists": "Another sprint is running. Complete it before starting this one.",
  "sprint-full": "That sprint already holds 300 items, the most a sprint can hold.",
  "not-plannable": "That sprint has completed, so it can't change. Reload to see the latest.",
  "not-active": "This sprint isn't running any more. Reload to see the latest.",
};

const BOARD_CHANGED = "The backlog changed while you were moving items. It shows the latest now; try again.";

export type SprintResult = { outcome: "done" } | { outcome: "refused"; message: string };

/** Runs a sprint command and turns its refusals into words (Phase 8 D3 to D7). */
async function sprintCall(
  work: Parameters<typeof runCall>[0],
  messages: Parameters<typeof runCall>[1] = {},
) {
  return runCall<SprintResult>(
    async (actor) => {
      try {
        await work(actor);
      } catch (error) {
        if (error instanceof SprintRefusedError) return { outcome: "refused", message: REFUSALS[error.reason] };
        if (error instanceof BoardChangedError) {
          refresh();
          return { outcome: "refused", message: BOARD_CHANGED };
        }
        throw error;
      }
      refresh();
      return { outcome: "done" };
    },
    {
      conflict: "The sprint was changed elsewhere. Reload to see the latest.",
      validation_failed:
        "Check the sprint: a name of 1 to 80 characters, a goal of up to 500, and an end date on or after the start, within a year.",
      ...messages,
    },
  );
}

/** Adds a planned sprint (5.2, D3). */
export async function createSprintAction(input: { projectId: string; name: string | null }) {
  return sprintCall((actor) =>
    createSprint(getDatabase(), actor, {
      projectId: uuid.parse(input.projectId),
      name: input.name === null ? null : z.string().max(400).parse(input.name),
    }),
  );
}

/** Renames, re-dates or sets the goal of a sprint (D7). */
export async function updateSprintAction(input: { sprintId: string; version: number; details: unknown }) {
  return sprintCall((actor) =>
    updateSprint(getDatabase(), actor, {
      sprintId: uuid.parse(input.sprintId),
      expectedVersion: version.parse(input.version),
      details: details.parse(input.details),
    }),
  );
}

/** Moves a planned sprint up or down the plan (D7). */
export async function moveSprintAction(input: { sprintId: string; version: number; direction: string }) {
  return sprintCall((actor) =>
    moveSprint(getDatabase(), actor, {
      sprintId: uuid.parse(input.sprintId),
      expectedVersion: version.parse(input.version),
      direction: z.enum(["up", "down"]).parse(input.direction),
    }),
  );
}

/** Deletes a planned sprint; its items go back to the backlog (D7). */
export async function deleteSprintAction(input: { sprintId: string; version: number }) {
  return sprintCall((actor) =>
    deleteSprint(getDatabase(), actor, {
      sprintId: uuid.parse(input.sprintId),
      expectedVersion: version.parse(input.version),
    }),
  );
}

/** Starts a planned sprint (5.3, D5). The key makes a retry safe. */
export async function startSprintAction(input: {
  sprintId: string;
  version: number;
  details: unknown;
  requestKey: string;
}) {
  return sprintCall((actor) =>
    startSprint(getDatabase(), actor, {
      sprintId: uuid.parse(input.sprintId),
      expectedVersion: version.parse(input.version),
      details: details.parse(input.details),
      requestKey: uuid.parse(input.requestKey),
    }),
  );
}

const destination = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("backlog") }),
  z.strictObject({ kind: z.literal("sprint"), sprintId: uuid }),
  z.strictObject({ kind: z.literal("new"), name: z.string().max(400).nullable() }),
]);

/** Completes the active sprint; unfinished items go where the person chose (5.4, D6). */
export async function completeSprintAction(input: {
  sprintId: string;
  version: number;
  destination: unknown;
  requestKey: string;
}) {
  return sprintCall(
    (actor) =>
      completeSprint(getDatabase(), actor, {
        sprintId: uuid.parse(input.sprintId),
        expectedVersion: version.parse(input.version),
        destination: destination.parse(input.destination),
        requestKey: uuid.parse(input.requestKey),
      }),
    { validation_failed: "Choose where unfinished items go: the backlog, a planned sprint or a new one." },
  );
}

/** Moves items between the backlog and sprints, and ranks them (5.1, D10). */
export async function planItemsAction(input: {
  itemIds: string[];
  sprintId: string | null;
  position: unknown;
  requestKey: string;
}) {
  return sprintCall(
    (actor) =>
      planItems(getDatabase(), actor, {
        itemIds: z.array(uuid).min(1).max(MAX_PLAN_ITEMS).parse(input.itemIds),
        sprintId: input.sprintId === null ? null : uuid.parse(input.sprintId),
        position: position.parse(input.position),
        requestKey: uuid.parse(input.requestKey),
      }),
    {
      forbidden: "You can't edit one of these items, so nothing was moved.",
      validation_failed: "Only stories, tasks and bugs go into sprints; epics and subtasks don't. Nothing was moved.",
    },
  );
}

/** Creates an item at the bottom of a backlog section (D13). */
export async function createBacklogItemAction(input: {
  projectId: string;
  itemTypeId: string;
  priorityId: string;
  summary: string;
  sprintId: string | null;
  requestKey: string;
}) {
  return runCall(
    async (actor) => {
      const created = await createItem(getDatabase(), actor, {
        projectId: uuid.parse(input.projectId),
        itemTypeId: uuid.parse(input.itemTypeId),
        priorityId: uuid.parse(input.priorityId),
        summary: z.string().max(1000).parse(input.summary),
        description: null,
        assigneeUserId: null,
        labels: [],
        dueDate: null,
        parentId: null,
        restriction: null,
        sprintId: input.sprintId === null ? null : uuid.parse(input.sprintId),
        requestKey: uuid.parse(input.requestKey),
      });
      refresh();
      return { key: created.key };
    },
    { validation_failed: "Give the item a summary of up to 255 characters on one line." },
  );
}

/** One backlog row read again after a live update (D23). Null when it isn't shown to this reader. */
export async function getBacklogRowAction(input: {
  projectKey: string;
  itemId: string;
  view: { filter?: string; saved?: string; q?: string; rows?: string; epic?: string };
}) {
  return runCall((actor) =>
    getBacklogRow(getDatabase(), actor, {
      projectKey: z.string().regex(/^[A-Z]{2,10}$/).parse(input.projectKey),
      itemId: uuid.parse(input.itemId),
      view: parseBacklogView({
        filter: z.string().max(100).optional().parse(input.view.filter),
        saved: z.string().max(300).optional().parse(input.view.saved),
        q: z.string().max(100).optional().parse(input.view.q),
        rows: z.string().max(5).optional().parse(input.view.rows),
        epic: z.string().max(12).optional().parse(input.view.epic),
      }),
    }),
  );
}
