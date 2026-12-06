"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { getDatabase } from "@/db";
import type { ActionState } from "@/http/action-state";
import { runAction, text } from "@/http/run-action";
import {
  changeVersionState,
  createComponent,
  createVersion,
  deleteComponent,
  deleteVersion,
  ReleaseRefusedError,
  updateComponent,
  updateVersion,
  type ReleaseRefusal,
} from "@/modules/releases/releases";
import { releaseVersion } from "@/workflows/release-version";

const id = (form: FormData, name: string) => z.uuid().parse(text(form, name));
const version = (form: FormData) => z.coerce.number().int().positive().parse(text(form, "version"));
const day = (form: FormData, name: string) => {
  const value = text(form, name);
  return value ? z.iso.date().parse(value) : null;
};
const projectKey = (form: FormData) =>
  z
    .string()
    .regex(/^[A-Z]{2,10}$/)
    .parse(text(form, "projectKey"));

function refresh(): void {
  revalidatePath("/", "layout");
}

const REFUSALS: Record<ReleaseRefusal, string> = {
  "name-taken": "This project already has one with that name.",
  limit: "This project has as many as it can hold. Delete one you no longer use first.",
  "in-use": "Items still use it. Remove it from those items first.",
  busy: "Items are still moving into or out of this version. Try again when the move has finished.",
  state: "The version's state changed elsewhere. Reload to see the latest.",
};

/** Runs a release command and turns its refusals into words (Phase 15 D5, D8, C2). */
async function releaseAction(
  work: Parameters<typeof runAction>[0],
  messages: Parameters<typeof runAction>[1] = {},
): Promise<ActionState> {
  let refused: string | null = null;
  const state = await runAction(async (actor, requestId) => {
    try {
      return await work(actor, requestId);
    } catch (error) {
      if (error instanceof ReleaseRefusedError) refused = REFUSALS[error.reason];
      throw error;
    }
  }, messages);
  return refused && state.status === "failed" ? { status: "failed", message: refused } : state;
}

const VERSION_CHECK =
  "Check the version: a name of 1 to 100 characters, a description of up to 1,000, and a release date on or after the start.";
const COMPONENT_CHECK =
  "Check the component: a name of 1 to 100 characters, a description of up to 1,000, and a default assignee who can be assigned items here.";
const CHANGED = { conflict: "It was changed elsewhere. Reload to see the latest." };

function versionDetails(form: FormData) {
  return {
    name: text(form, "name"),
    description: text(form, "description"),
    startDate: day(form, "startDate"),
    releaseDate: day(form, "releaseDate"),
  };
}

/** Adds an unreleased version and opens it (13.1, D6). */
export async function createVersionAction(_previous: ActionState, form: FormData): Promise<ActionState> {
  let opened: string | undefined;
  const state = await releaseAction(
    async (actor) => {
      const key = projectKey(form);
      const { versionId } = await createVersion(getDatabase(), actor, {
        projectId: id(form, "projectId"),
        details: versionDetails(form),
      });
      opened = `/projects/${key}/releases/${versionId}`;
      refresh();
      return { message: "Version created." };
    },
    { validation_failed: VERSION_CHECK },
  );
  if (opened && state.status === "done") redirect(opened);
  return state;
}

/** Renames, describes or re-dates a version (D8). */
export async function updateVersionAction(_previous: ActionState, form: FormData): Promise<ActionState> {
  return releaseAction(
    async (actor) => {
      await updateVersion(getDatabase(), actor, {
        versionId: id(form, "versionId"),
        expectedVersion: version(form),
        details: versionDetails(form),
      });
      refresh();
      return { message: "Saved." };
    },
    { validation_failed: VERSION_CHECK, ...CHANGED },
  );
}

/** Releases a version, moving its unfinished items or leaving them (13.3, D14). */
export async function releaseVersionAction(_previous: ActionState, form: FormData): Promise<ActionState> {
  return releaseAction(
    async (actor) => {
      const choice = text(form, "unfinished");
      const result = await releaseVersion(getDatabase(), actor, {
        versionId: id(form, "versionId"),
        expectedVersion: version(form),
        releaseDate: z.iso.date().parse(text(form, "releaseDate")),
        moveTo: choice && choice !== "leave" ? z.uuid().parse(choice) : null,
        requestKey: id(form, "requestKey"),
      });
      refresh();
      return {
        message: result.jobId
          ? "Released. Its unfinished items are moving to the version you chose."
          : "Released.",
      };
    },
    {
      validation_failed:
        "Choose a release date on or after the start date, and an unreleased version for the unfinished items.",
      ...CHANGED,
    },
  );
}

const STEP_MESSAGES = { unrelease: "Unreleased.", archive: "Archived.", unarchive: "Unarchived." } as const;

/** Unreleases, archives or unarchives a version (D9). */
export async function changeVersionStateAction(_previous: ActionState, form: FormData): Promise<ActionState> {
  return releaseAction(
    async (actor) => {
      const step = z.enum(["unrelease", "archive", "unarchive"]).parse(text(form, "step"));
      await changeVersionState(getDatabase(), actor, {
        versionId: id(form, "versionId"),
        expectedVersion: version(form),
        step,
      });
      refresh();
      return { message: STEP_MESSAGES[step] };
    },
    CHANGED,
  );
}

/** Deletes a version no item uses (D8), then goes back to the list. */
export async function deleteVersionAction(_previous: ActionState, form: FormData): Promise<ActionState> {
  let back: string | undefined;
  const state = await releaseAction(async (actor) => {
    const key = projectKey(form);
    await deleteVersion(getDatabase(), actor, { versionId: id(form, "versionId"), expectedVersion: version(form) });
    back = `/projects/${key}/releases`;
    refresh();
    return { message: "Deleted." };
  }, CHANGED);
  if (back && state.status === "done") redirect(back);
  return state;
}

function componentDetails(form: FormData) {
  const assignee = text(form, "defaultAssigneeUserId");
  return {
    name: text(form, "name"),
    description: text(form, "description"),
    defaultAssigneeUserId: assignee ? z.uuid().parse(assignee) : null,
  };
}

/** Adds a component (1.5, D1). */
export async function createComponentAction(_previous: ActionState, form: FormData): Promise<ActionState> {
  return releaseAction(
    async (actor) => {
      await createComponent(getDatabase(), actor, {
        projectId: id(form, "projectId"),
        details: componentDetails(form),
      });
      refresh();
      return { message: "Component created." };
    },
    { validation_failed: COMPONENT_CHECK },
  );
}

/** Renames, describes or changes the default assignee of a component (D1, D3). */
export async function updateComponentAction(_previous: ActionState, form: FormData): Promise<ActionState> {
  return releaseAction(
    async (actor) => {
      await updateComponent(getDatabase(), actor, {
        componentId: id(form, "componentId"),
        expectedVersion: version(form),
        details: componentDetails(form),
      });
      refresh();
      return { message: "Saved." };
    },
    { validation_failed: COMPONENT_CHECK, ...CHANGED },
  );
}

/** Deletes a component no item uses (D5). */
export async function deleteComponentAction(_previous: ActionState, form: FormData): Promise<ActionState> {
  return releaseAction(async (actor) => {
    await deleteComponent(getDatabase(), actor, {
      componentId: id(form, "componentId"),
      expectedVersion: version(form),
    });
    refresh();
    return { message: "Deleted." };
  }, CHANGED);
}
