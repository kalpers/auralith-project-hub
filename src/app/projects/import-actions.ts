"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { getDatabase } from "@/db";
import type { ActionState } from "@/http/action-state";
import { runAction, text } from "@/http/run-action";
import { cancelImport, checkImport, startImport } from "@/workflows/import-csv";

const id = (form: FormData, name: string) => z.uuid().parse(text(form, name));

/** Saves the column mapping and starts the dry run (17.2, Phase 19 D9, D14). */
export async function checkImportAction(_previous: ActionState, form: FormData) {
  return runAction(
    async (actor) => {
      const mapping: Record<string, string> = {};
      for (const [name, value] of form.entries()) {
        if (/^column-\d{1,3}$/.test(name) && typeof value === "string") mapping[name.slice(7)] = value;
      }
      await checkImport(getDatabase(), actor, { runId: id(form, "runId"), mapping });
      revalidatePath("/", "layout");
      return { message: "Checking the file. Nothing is created yet." };
    },
    {
      validation_failed: "Summary must be matched to a column, and each field to one column at most.",
      not_possible: "This import can't be checked now.",
    },
  );
}

/** Starts creating the items of a checked file in the background (D15). */
export async function startImportAction(_previous: ActionState, form: FormData) {
  return runAction(
    async (actor) => {
      await startImport(getDatabase(), actor, {
        runId: id(form, "runId"),
        requestKey: z.string().min(1).max(200).parse(text(form, "requestKey")),
      });
      revalidatePath("/", "layout");
      return { message: "The import has started." };
    },
    { not_possible: "Check the file again before starting." },
  );
}

/** Cancels an import. Items already created stay (D18). */
export async function cancelImportAction(_previous: ActionState, form: FormData) {
  let projectKey: string | undefined;
  const state = await runAction(
    async (actor) => {
      await cancelImport(getDatabase(), actor, id(form, "runId"));
      projectKey = text(form, "projectKey");
      revalidatePath("/", "layout");
      return { message: "The import was cancelled." };
    },
    { not_possible: "This import has finished." },
  );
  if (projectKey && /^[A-Z]{2,10}$/.test(projectKey)) redirect(`/projects/${projectKey}/import`);
  return state;
}
