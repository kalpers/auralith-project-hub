"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { getDatabase } from "@/db";
import type { ActionState } from "@/http/action-state";
import { runAction, text } from "@/http/run-action";
import { deleteItem, restoreItem } from "@/modules/work-items/trash";
import { cloneItem } from "@/workflows/clone-item";
import { moveItem } from "@/workflows/move-item";

const id = (form: FormData, name: string) => z.uuid().parse(text(form, name));

function refresh(): void {
  revalidatePath("/", "layout");
}

const NOT_POSSIBLE =
  "This can't be done as it is: the other project doesn't use this item's type, or the item has too many subtasks. Check the details and try again.";

/** Copies an item, with options, and opens the copy (2.7, Phase 18 D9 to D12). */
export async function cloneItemAction(_previous: ActionState, form: FormData) {
  let created: string | undefined;
  const state = await runAction(
    async (actor) => {
      const target = text(form, "targetProjectId");
      const result = await cloneItem(getDatabase(), actor, {
        itemId: id(form, "itemId"),
        targetProjectId: target ? z.uuid().parse(target) : undefined,
        summary: text(form, "summary"),
        includeSubtasks: text(form, "includeSubtasks") === "on",
        includeLinks: text(form, "includeLinks") === "on",
        requestKey: id(form, "requestKey"),
      });
      created = result.key;
      refresh();
      return { message: `${result.key} created.` };
    },
    { not_possible: NOT_POSSIBLE, validation_failed: "Check the summary and the fields the other project requires." },
  );
  if (created) redirect(`/items/${created}`);
  return state;
}

/** Moves an item to another project, after the mover has read what it gives up (2.8, D13). */
export async function moveItemAction(_previous: ActionState, form: FormData) {
  let moved: string | undefined;
  const state = await runAction(
    async (actor) => {
      const result = await moveItem(getDatabase(), actor, {
        itemId: id(form, "itemId"),
        targetProjectId: id(form, "targetProjectId"),
        requestKey: id(form, "requestKey"),
      });
      moved = result.key;
      refresh();
      return { message: `Moved to ${result.key}.` };
    },
    { not_possible: NOT_POSSIBLE },
  );
  if (moved) redirect(`/items/${moved}`);
  return state;
}

/** Moves an item and its subtasks to the project's trash, after confirmation (2.10, D18). */
export async function deleteItemAction(_previous: ActionState, form: FormData) {
  let projectKey: string | undefined;
  const state = await runAction(
    async (actor) => {
      projectKey = z.string().regex(/^[A-Z]{2,10}$/).parse(text(form, "projectKey"));
      await deleteItem(getDatabase(), actor, { itemId: id(form, "itemId"), confirmKey: text(form, "confirmKey") });
      refresh();
      return { message: "The item is in the trash." };
    },
    { validation_failed: "Type the item's key exactly to confirm.", not_possible: NOT_POSSIBLE },
  );
  if (state.status === "done" && projectKey) redirect(`/projects/${projectKey}/items`);
  return state;
}

/** Puts an item back from the trash (D19). */
export async function restoreItemAction(_previous: ActionState, form: FormData) {
  return runAction(
    async (actor) => {
      await restoreItem(getDatabase(), actor, { itemId: id(form, "itemId") });
      refresh();
      return { message: "The item is restored." };
    },
    { not_possible: "Restore the parent item first." },
  );
}
