"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { getDatabase } from "@/db";
import { runAction, text } from "@/http/run-action";
import { AppError } from "@/infrastructure/errors/app-error";
import {
  archiveLinkType,
  archiveRankedEntry,
  changeLinkType,
  createLinkType,
  createRankedEntry,
  moveRankedEntry,
  renameRankedEntry,
  setDefaultRankedEntry,
} from "@/modules/work-items/global-lists";
import { normalizeLinkPhrase, normalizeListName } from "@/modules/work-items/list-rules";

const uuid = z.uuid();
const id = (form: FormData) => uuid.parse(text(form, "entryId"));
const version = (form: FormData) => z.coerce.number().int().positive().parse(text(form, "version"));
const kind = (form: FormData) => z.enum(["priority", "resolution"]).parse(text(form, "list"));

function listName(form: FormData, field = "name"): string {
  const name = normalizeListName(text(form, field));
  if (!name) throw new AppError("validation_failed");
  return name;
}

function phrase(form: FormData, field: string): string {
  const value = normalizeLinkPhrase(text(form, field));
  if (!value) throw new AppError("validation_failed");
  return value;
}

const messages = {
  conflict: "Another entry has this name, or this one was changed elsewhere. Reload and try again.",
  validation_failed:
    "That can't be done: names are one line of up to 60 characters (40 for link types), the list has a limit, and the default or a built-in link type can't be archived.",
};

function refresh(): void {
  revalidatePath("/", "layout");
}

export async function createListEntryAction(_previous: unknown, form: FormData) {
  return runAction(async (actor) => {
    await createRankedEntry(getDatabase(), actor, { list: kind(form), name: listName(form) });
    refresh();
    return { message: "Added." };
  }, messages);
}

export async function renameListEntryAction(_previous: unknown, form: FormData) {
  return runAction(async (actor) => {
    await renameRankedEntry(getDatabase(), actor, {
      list: kind(form),
      id: id(form),
      name: listName(form),
      expectedVersion: version(form),
    });
    refresh();
    return { message: "Saved." };
  }, messages);
}

export async function moveListEntryAction(_previous: unknown, form: FormData) {
  return runAction(async (actor) => {
    await moveRankedEntry(getDatabase(), actor, {
      list: kind(form),
      id: id(form),
      direction: z.enum(["up", "down"]).parse(text(form, "direction")),
      expectedVersion: version(form),
    });
    refresh();
    return { message: "Moved." };
  }, messages);
}

export async function setDefaultListEntryAction(_previous: unknown, form: FormData) {
  return runAction(async (actor) => {
    await setDefaultRankedEntry(getDatabase(), actor, {
      list: kind(form),
      id: id(form),
      expectedVersion: version(form),
    });
    refresh();
    return { message: "Default changed." };
  }, messages);
}

export async function archiveListEntryAction(_previous: unknown, form: FormData) {
  return runAction(async (actor) => {
    const archived = text(form, "archived") === "yes";
    await archiveRankedEntry(getDatabase(), actor, {
      list: kind(form),
      id: id(form),
      archived,
      expectedVersion: version(form),
    });
    refresh();
    return { message: archived ? "Archived." : "Restored." };
  }, messages);
}

export async function createLinkTypeAction(_previous: unknown, form: FormData) {
  return runAction(async (actor) => {
    const symmetric = text(form, "symmetric") === "on";
    await createLinkType(getDatabase(), actor, {
      name: phrase(form, "name"),
      outward: phrase(form, "outward"),
      inward: symmetric ? phrase(form, "outward") : phrase(form, "inward"),
      symmetric,
    });
    refresh();
    return { message: "Link type added." };
  }, messages);
}

export async function changeLinkTypeAction(_previous: unknown, form: FormData) {
  return runAction(async (actor) => {
    await changeLinkType(getDatabase(), actor, {
      id: id(form),
      name: phrase(form, "name"),
      outward: phrase(form, "outward"),
      inward: text(form, "inward") ? phrase(form, "inward") : phrase(form, "outward"),
      expectedVersion: version(form),
    });
    refresh();
    return { message: "Saved." };
  }, messages);
}

export async function archiveLinkTypeAction(_previous: unknown, form: FormData) {
  return runAction(async (actor) => {
    const archived = text(form, "archived") === "yes";
    await archiveLinkType(getDatabase(), actor, {
      id: id(form),
      archived,
      expectedVersion: version(form),
    });
    refresh();
    return { message: archived ? "Archived." : "Restored." };
  }, messages);
}
