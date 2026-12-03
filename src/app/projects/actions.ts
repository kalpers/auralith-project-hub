"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { getDatabase } from "@/db";
import type { ActionState } from "@/http/action-state";
import { AppError } from "@/infrastructure/errors/app-error";
import { runAction, text } from "@/http/run-action";
import {
  ADJUSTABLE_ROLES,
  ESTIMATE_UNITS,
  normalizeKey,
  PROJECT_COLORS,
  PROJECT_ROLES,
  PROJECT_TEMPLATES,
  ROLE_OPTIONS,
  type ProjectPrincipal,
} from "@/modules/permissions/project-permissions";
import {
  createProject,
  setProjectRole,
  setRolePermissions,
  updateProject,
} from "@/modules/projects/projects";

const id = (form: FormData, name: string) => z.uuid().parse(text(form, name));
const version = (form: FormData) => z.coerce.number().int().positive().parse(text(form, "version"));

/** Plain text without control characters, except line breaks in a description (D11). */
const projectName = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^\P{C}+$/u);
const description = z
  .string()
  .trim()
  .max(2000)
  .regex(/^(?:[^\p{C}]|\r|\n|\t)*$/u);

function principal(form: FormData): ProjectPrincipal {
  const [type, value] = text(form, "principal").split(":");
  return { type: z.enum(["user", "group", "sbu"]).parse(type), id: z.uuid().parse(value) };
}

function refresh(): void {
  revalidatePath("/", "layout");
}

/** Opens the new project when it is made. A taken key gets its own message (D10). */
export async function createProjectAction(_previous: ActionState, form: FormData) {
  let created: string | undefined;
  let keyTaken = false;
  const state = await runAction(
    async (actor) => {
      const key = normalizeKey(text(form, "key"));
      if (!key) throw new AppError("validation_failed");
      const result = await createProject(getDatabase(), actor, {
        sbuId: id(form, "sbuId"),
        key,
        name: projectName.parse(text(form, "name")),
        description: description.parse(text(form, "description")),
        leadUserId: id(form, "leadUserId"),
        color: z.enum(PROJECT_COLORS).parse(text(form, "color")),
        template: z.enum(PROJECT_TEMPLATES).parse(text(form, "template")),
        estimateUnit: z.enum(ESTIMATE_UNITS).parse(text(form, "estimateUnit") || "points"),
      });
      if (result.outcome === "key-taken") {
        keyTaken = true;
        throw new AppError("conflict");
      }
      created = result.key;
      refresh();
      return { message: `Project ${result.key} created.` };
    },
    {
      conflict: "This SBU already has a project with this name.",
      validation_failed:
        "Check the fields: the key is 2 to 10 letters, and the lead must belong to the SBU.",
    },
  );
  if (keyTaken) return { status: "failed", message: "This key is in use." } satisfies ActionState;
  if (created) redirect(`/projects/${created}`);
  return state;
}

export async function updateProjectAction(_previous: ActionState, form: FormData) {
  return runAction(
    async (actor) => {
      await updateProject(getDatabase(), actor, {
        projectId: id(form, "projectId"),
        name: projectName.parse(text(form, "name")),
        description: description.parse(text(form, "description")),
        leadUserId: id(form, "leadUserId"),
        color: z.enum(PROJECT_COLORS).parse(text(form, "color")),
        estimateUnit: text(form, "estimateUnit") ? z.enum(ESTIMATE_UNITS).parse(text(form, "estimateUnit")) : undefined,
        expectedVersion: version(form),
      });
      refresh();
      return { message: "Saved." };
    },
    {
      conflict:
        "This name is in use in the SBU, or the project was changed elsewhere. Reload and try again.",
      validation_failed: "Choose a lead who can browse the project.",
    },
  );
}

const changedElsewhere = {
  conflict: "The project's access was changed elsewhere. Reload and try again.",
};

export async function setProjectRoleAction(_previous: ActionState, form: FormData) {
  return runAction(async (actor) => {
    const role = text(form, "role");
    await setProjectRole(getDatabase(), actor, {
      projectId: id(form, "projectId"),
      principal: principal(form),
      role: role === "none" ? null : z.enum(PROJECT_ROLES).parse(role),
      expectedVersion: version(form),
    });
    refresh();
    return { message: role === "none" ? "Access removed." : "Saved." };
  }, changedElsewhere);
}

export async function setRolePermissionsAction(_previous: ActionState, form: FormData) {
  return runAction(async (actor) => {
    const role = z.enum(ADJUSTABLE_ROLES).parse(text(form, "role"));
    await setRolePermissions(getDatabase(), actor, {
      projectId: id(form, "projectId"),
      role,
      permissions: z.array(z.enum(ROLE_OPTIONS[role])).parse(form.getAll("permission")),
      expectedVersion: version(form),
    });
    refresh();
    return { message: "Saved." };
  }, changedElsewhere);
}
