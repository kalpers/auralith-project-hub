"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { getDatabase } from "@/db";
import { runCall } from "@/http/run-action";
import {
  discardWorkflowDraft,
  publishWorkflow,
  restartStatusMove,
  saveWorkflowDraft,
  type PublishResult,
} from "@/modules/workflows/workflows";

const uuid = z.uuid();
const version = z.number().int().positive();

function refresh(): void {
  revalidatePath("/", "layout");
}

const changedElsewhere = {
  conflict:
    "The workflow was changed elsewhere, or its items are still being moved. Reload to see the latest version.",
};

/** Saves the editor's work without publishing it (3.3, Phase 6 D13). */
export async function saveWorkflowDraftAction(input: {
  projectId: string;
  version: number;
  draft: unknown;
}) {
  return runCall(async (actor) => {
    const result = await saveWorkflowDraft(getDatabase(), actor, {
      projectId: uuid.parse(input.projectId),
      expectedVersion: version.parse(input.version),
      draft: input.draft,
    });
    refresh();
    return result;
  }, { ...changedElsewhere, validation_failed: "The draft isn't in a form that can be saved. Reload the editor." });
}

export async function discardWorkflowDraftAction(input: { projectId: string; version: number }) {
  return runCall(async (actor) => {
    await discardWorkflowDraft(getDatabase(), actor, {
      projectId: uuid.parse(input.projectId),
      expectedVersion: version.parse(input.version),
    });
    refresh();
  }, changedElsewhere);
}

/** Publishes the editor's workflow as the next version (3.3, 3.7, Phase 6 D13). */
export async function publishWorkflowAction(input: {
  projectId: string;
  version: number;
  definition: unknown;
  moves: Record<string, string>;
}) {
  return runCall<PublishResult>(async (actor) => {
    const result = await publishWorkflow(getDatabase(), actor, {
      projectId: uuid.parse(input.projectId),
      expectedVersion: version.parse(input.version),
      definition: input.definition,
      moves: z.record(uuid, z.string().max(40)).parse(input.moves),
    });
    refresh();
    return result;
  }, {
    ...changedElsewhere,
    validation_failed:
      "The workflow can't be published yet. Fix the problems listed, and choose where items in removed statuses go.",
  });
}

/** Runs a failed or cancelled status move again (Phase 6 D14). */
export async function restartStatusMoveAction(input: { projectId: string; version: number }) {
  return runCall(async (actor) => {
    await restartStatusMove(getDatabase(), actor, {
      projectId: uuid.parse(input.projectId),
      expectedVersion: version.parse(input.version),
    });
    refresh();
  }, changedElsewhere);
}
