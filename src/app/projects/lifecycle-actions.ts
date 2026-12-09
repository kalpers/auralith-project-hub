"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { getDatabase } from "@/db";
import type { ActionState } from "@/http/action-state";
import { AppError } from "@/infrastructure/errors/app-error";
import { runAction, text } from "@/http/run-action";
import { archiveProject, changeProjectKey, restoreProject } from "@/modules/projects/project-lifecycle";
import { deleteProject } from "@/workflows/delete-project";

const id = (form: FormData, name: string) => z.uuid().parse(text(form, name));

function refresh(): void {
  revalidatePath("/", "layout");
}

const ARCHIVE_REFUSED = {
  not_possible: "A sprint is active or work on this project is still running. Finish it, then archive the project.",
};

/** Archives a project: read only, hidden from pickers (1.6, Phase 18 D1 to D4). */
export async function archiveProjectAction(_previous: ActionState, form: FormData) {
  return runAction(async (actor) => {
    await archiveProject(getDatabase(), actor, { projectId: id(form, "projectId") });
    refresh();
    return { message: "The project is archived." };
  }, ARCHIVE_REFUSED);
}

/** Restores an archived project (D6). */
export async function restoreProjectAction(_previous: ActionState, form: FormData) {
  return runAction(async (actor) => {
    await restoreProject(getDatabase(), actor, { projectId: id(form, "projectId") });
    refresh();
    return { message: "The project is restored." };
  });
}

/** Changes a project's key; the old key keeps working as a redirect (1.7, D7). */
export async function changeProjectKeyAction(_previous: ActionState, form: FormData) {
  let changed: string | undefined;
  const state = await runAction(
    async (actor) => {
      const result = await changeProjectKey(getDatabase(), actor, {
        projectId: id(form, "projectId"),
        newKey: text(form, "newKey"),
        expectedVersion: z.coerce.number().int().positive().parse(text(form, "version")),
      });
      if (result.outcome === "key-taken") throw new AppError("not_possible");
      if (result.outcome === "changed") changed = result.key;
      refresh();
      return { message: result.outcome === "same" ? "That is already the key." : `The key is now ${changed}.` };
    },
    {
      validation_failed: "A key is 2 to 10 capital letters.",
      not_possible: "This key is in use, or a project or an item used it before.",
      conflict: "This was changed elsewhere. Reload and try again.",
    },
  );
  if (changed) redirect(`/projects/${changed}/settings/lifecycle`);
  return state;
}

/** Starts deleting an archived project for good; only for organization admins (1.6, D5, C3). */
export async function deleteProjectAction(_previous: ActionState, form: FormData) {
  return runAction(
    async (actor) => {
      await deleteProject(getDatabase(), actor, {
        projectId: id(form, "projectId"),
        confirmKey: text(form, "confirmKey"),
      });
      refresh();
      return { message: "Deleting the project has started. It disappears from this list when it is done." };
    },
    { validation_failed: "Type the project's key exactly to confirm.", not_possible: "Only an archived project can be deleted." },
  );
}
