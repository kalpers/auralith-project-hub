"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { getDatabase } from "@/db";
import { AppError } from "@/infrastructure/errors/app-error";
import type { ActionState } from "@/http/action-state";
import { runAction, runCall, text } from "@/http/run-action";
import { FilterError } from "@/modules/filters/filter-language";
import {
  copyFilter,
  deleteFilter,
  renameFilter,
  saveFilter,
  setFilterShares,
  setQuickFilters,
  updateFilter,
} from "@/modules/filters/saved-filters";
import { quickFind } from "@/modules/search/item-search";
import { cancelBulkEdit, startBulkEdit } from "@/workflows/bulk-edit";

/** Search, saved filters, quick filters and bulk edit (Phase 14). */

const id = (form: FormData, name: string) => z.uuid().parse(text(form, name));
const ids = (form: FormData, name: string) =>
  z.array(z.uuid()).max(1000).parse(form.getAll(name).filter((value) => typeof value === "string" && value !== ""));
const version = (form: FormData) => z.coerce.number().int().positive().parse(text(form, "version"));
const columns = (form: FormData) =>
  text(form, "columns")
    .split(",")
    .map((column) => column.trim())
    .filter(Boolean)
    .slice(0, 20);

function refresh(): void {
  revalidatePath("/", "layout");
}

/** A mistake in the text is the person's to fix, not an unexpected error. */
async function checked<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof FilterError) throw new AppError("validation_failed");
    throw error;
  }
}

const filterMessages = {
  conflict: "You have a filter with this name, or 200 filters already, or it was changed elsewhere.",
  validation_failed: "Check the name (1 to 100 characters on one line) and fix any mistake in the filter.",
};

export async function saveFilterAction(_previous: ActionState, form: FormData) {
  let created = "";
  const state = await runAction(async (actor) => {
    created = await checked(() =>
      saveFilter(getDatabase(), actor, { name: text(form, "name"), query: text(form, "query"), columns: columns(form) }),
    );
    refresh();
    return { message: "Filter saved." };
  }, filterMessages);
  if (created) redirect(`/search?filter=${created}`);
  return state;
}

export async function updateFilterAction(_previous: ActionState, form: FormData) {
  return runAction(async (actor) => {
    await checked(() =>
      updateFilter(getDatabase(), actor, {
        filterId: id(form, "filterId"),
        name: text(form, "name"),
        query: text(form, "query"),
        columns: columns(form),
        expectedVersion: version(form),
      }),
    );
    refresh();
    return { message: "Filter saved." };
  }, filterMessages);
}

export async function renameFilterAction(_previous: ActionState, form: FormData) {
  return runAction(async (actor) => {
    await renameFilter(getDatabase(), actor, {
      filterId: id(form, "filterId"),
      name: text(form, "name"),
      expectedVersion: version(form),
    });
    refresh();
    return { message: "Renamed." };
  }, filterMessages);
}

export async function deleteFilterAction(_previous: ActionState, form: FormData) {
  const state = await runAction(async (actor) => {
    await deleteFilter(getDatabase(), actor, id(form, "filterId"));
    refresh();
    return { message: "Filter deleted." };
  });
  if (state.status === "done") redirect("/filters");
  return state;
}

export async function setFilterSharesAction(_previous: ActionState, form: FormData) {
  return runAction(
    async (actor) => {
      await setFilterShares(getDatabase(), actor, {
        filterId: id(form, "filterId"),
        groupIds: ids(form, "groupIds"),
        sbuIds: ids(form, "sbuIds"),
        projectIds: ids(form, "projectIds"),
        expectedVersion: version(form),
      });
      refresh();
      return { message: "Sharing saved." };
    },
    {
      conflict: "This filter was changed elsewhere. Reload and try again.",
      validation_failed: "Share with up to 50 groups, SBUs and projects that you belong to or can browse.",
    },
  );
}

export async function copyFilterAction(_previous: ActionState, form: FormData) {
  let created = "";
  const state = await runAction(
    async (actor) => {
      created = await copyFilter(getDatabase(), actor, { filterId: id(form, "filterId"), name: text(form, "name") });
      refresh();
      return { message: "Copy saved." };
    },
    { ...filterMessages, forbidden: "This filter refers to projects or items you can't view, so it can't be copied." },
  );
  if (created) redirect(`/search?filter=${created}`);
  return state;
}

export async function setQuickFiltersAction(_previous: ActionState, form: FormData) {
  return runAction(
    async (actor) => {
      await setQuickFilters(getDatabase(), actor, { projectId: id(form, "projectId"), filterIds: ids(form, "filterIds") });
      refresh();
      return { message: "Quick filters saved." };
    },
    { validation_failed: "Choose up to 6 filters shared with this project." },
  );
}

/** Starts a bulk edit and opens its progress (8.6, D25 to D29). */
export async function startBulkEditAction(_previous: ActionState, form: FormData) {
  let jobId = "";
  const state = await runAction(
    async (actor) => {
      const chosen = ids(form, "itemIds");
      const filterId = text(form, "filterId");
      let changes: unknown[];
      try {
        const parsed: unknown = JSON.parse(text(form, "changes"));
        if (!Array.isArray(parsed)) throw new AppError("validation_failed");
        changes = parsed;
      } catch {
        throw new AppError("validation_failed");
      }
      jobId = (
        await startBulkEdit(getDatabase(), actor, {
          itemIds: chosen.length > 0 ? chosen : null,
          text: text(form, "text").slice(0, 2000),
          filterId: filterId ? z.uuid().parse(filterId) : null,
          changes,
          requestKey: id(form, "requestKey"),
        })
      ).jobId;
      return { message: "Bulk edit started." };
    },
    {
      conflict: "You have a bulk edit running. Wait for it to finish, or cancel it.",
      validation_failed:
        "Check the changes. Changing status or sprint needs items from one project, and a value can't be used twice.",
    },
    { person: "bulk-edit" },
  );
  if (jobId) redirect(`/bulk/${jobId}`);
  return state;
}

export async function cancelBulkEditAction(_previous: ActionState, form: FormData) {
  return runAction(async (actor) => {
    await cancelBulkEdit(getDatabase(), actor, id(form, "jobId"));
    refresh();
    return { message: "The bulk edit stops after the items it is changing now." };
  });
}

/** Quick find (8.7, D24), from the dialog as it is typed in. */
export async function quickFindCall(query: string) {
  return runCall(
    (actor) => quickFind(getDatabase(), actor, typeof query === "string" ? query.slice(0, 200) : ""),
    {},
    { person: "search" },
  );
}
