"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { getDatabase } from "@/db";
import type { ActionState } from "@/http/action-state";
import { runAction, runCall, text } from "@/http/run-action";
import { AppError } from "@/infrastructure/errors/app-error";
import {
  addGadget,
  copyDashboard,
  createDashboard,
  deleteDashboard,
  moveGadgetTo,
  removeGadget,
  setDashboardShares,
  updateDashboard,
  updateGadget,
} from "@/modules/dashboards/dashboards";

/** Dashboards and their gadgets (Phase 16 D14 to D18). Every change is the owner's own. */

const id = (form: FormData, name: string) => z.uuid().parse(text(form, name));
const ids = (form: FormData, name: string) =>
  z.array(z.uuid()).max(100).parse(form.getAll(name).filter((value) => typeof value === "string" && value !== ""));
const version = (form: FormData) => z.coerce.number().int().positive().parse(text(form, "version"));
const layout = (form: FormData) => z.coerce.number().int().parse(text(form, "layout") || "2");

/** Settings come as JSON from the gadget dialog; the module checks them per type (D18). */
function settings(form: FormData): unknown {
  const raw = text(form, "settings");
  if (raw.length > 20_000) throw new AppError("validation_failed");
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new AppError("validation_failed");
  }
}

function refresh(dashboardId?: string): void {
  revalidatePath("/dashboards");
  if (dashboardId) revalidatePath(`/dashboards/${dashboardId}`);
}

const dashboardMessages = {
  conflict: "You have a dashboard with this name, or 50 dashboards already, or it was changed elsewhere. Reload and try again.",
  validation_failed: "Check the name (1 to 100 characters on one line) and the description (up to 500 characters).",
};

const gadgetMessages = {
  conflict: "This dashboard has 20 gadgets already, or it was changed elsewhere. Reload and try again.",
  validation_failed: "Check the gadget's settings. Its project or filter must be one you can open now.",
};

export async function createDashboardAction(_previous: ActionState, form: FormData) {
  let created = "";
  const state = await runAction(async (actor) => {
    created = await createDashboard(getDatabase(), actor, {
      name: text(form, "name"),
      description: text(form, "description"),
      layout: layout(form),
    });
    refresh();
    return { message: "Dashboard created." };
  }, dashboardMessages);
  if (created) redirect(`/dashboards/${created}?edit=1`);
  return state;
}

export async function updateDashboardAction(_previous: ActionState, form: FormData) {
  return runAction(async (actor) => {
    const dashboardId = id(form, "dashboardId");
    await updateDashboard(getDatabase(), actor, {
      dashboardId,
      name: text(form, "name"),
      description: text(form, "description"),
      layout: layout(form),
      expectedVersion: version(form),
    });
    refresh(dashboardId);
    return { message: "Saved." };
  }, dashboardMessages);
}

export async function deleteDashboardAction(_previous: ActionState, form: FormData) {
  const state = await runAction(async (actor) => {
    await deleteDashboard(getDatabase(), actor, { dashboardId: id(form, "dashboardId") });
    refresh();
    return { message: "Dashboard deleted." };
  });
  if (state.status === "done") redirect("/dashboards");
  return state;
}

export async function copyDashboardAction(_previous: ActionState, form: FormData) {
  let created = "";
  const state = await runAction(async (actor) => {
    created = await copyDashboard(getDatabase(), actor, { dashboardId: id(form, "dashboardId"), name: text(form, "name") });
    refresh();
    return { message: "Copy saved." };
  }, dashboardMessages);
  if (created) redirect(`/dashboards/${created}`);
  return state;
}

export async function setDashboardSharesAction(_previous: ActionState, form: FormData) {
  return runAction(
    async (actor) => {
      const dashboardId = id(form, "dashboardId");
      await setDashboardShares(getDatabase(), actor, {
        dashboardId,
        groupIds: ids(form, "groupIds"),
        sbuIds: ids(form, "sbuIds"),
        projectIds: ids(form, "projectIds"),
        expectedVersion: version(form),
      });
      refresh(dashboardId);
      return { message: "Sharing saved." };
    },
    {
      conflict: "This dashboard was changed elsewhere. Reload and try again.",
      validation_failed: "Share with up to 50 groups, SBUs and projects that you belong to or can browse.",
    },
  );
}

export async function addGadgetAction(_previous: ActionState, form: FormData) {
  return runAction(async (actor) => {
    const dashboardId = id(form, "dashboardId");
    await addGadget(getDatabase(), actor, {
      dashboardId,
      type: text(form, "type"),
      settings: settings(form),
      expectedVersion: version(form),
    });
    refresh(dashboardId);
    return { message: "Gadget added." };
  }, gadgetMessages);
}

export async function updateGadgetAction(_previous: ActionState, form: FormData) {
  return runAction(async (actor) => {
    const dashboardId = id(form, "dashboardId");
    await updateGadget(getDatabase(), actor, {
      gadgetId: id(form, "gadgetId"),
      settings: settings(form),
      expectedVersion: version(form),
    });
    refresh(dashboardId);
    return { message: "Gadget saved." };
  }, gadgetMessages);
}

/** Removes a gadget, from its menu in edit mode. */
export async function removeGadgetCall(input: { dashboardId: string; gadgetId: string; version: number }) {
  return runCall(async (actor) => {
    await removeGadget(getDatabase(), actor, {
      gadgetId: z.uuid().parse(input.gadgetId),
      expectedVersion: z.number().int().positive().parse(input.version),
    });
    refresh(z.uuid().parse(input.dashboardId));
  }, gadgetMessages);
}

/** Moves a gadget by drag or by its Move buttons (D16). */
export async function moveGadgetCall(input: {
  dashboardId: string;
  gadgetId: string;
  column: number;
  index: number;
  version: number;
}) {
  return runCall(async (actor) => {
    await moveGadgetTo(getDatabase(), actor, {
      gadgetId: z.uuid().parse(input.gadgetId),
      column: z.number().int().parse(input.column),
      index: z.number().int().min(0).max(100).parse(input.index),
      expectedVersion: z.number().int().positive().parse(input.version),
    });
    refresh(z.uuid().parse(input.dashboardId));
  }, gadgetMessages);
}
