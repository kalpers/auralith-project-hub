"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { getDatabase } from "@/db";
import type { ActionState } from "@/http/action-state";
import { runAction, text } from "@/http/run-action";
import { EMAIL_CHOICES } from "@/modules/notifications/notification-kinds";
import { markAllRead, markNotificationRead, openNotification } from "@/modules/notifications/notifications";
import { setMyPreferences } from "@/modules/notifications/preferences";
import { setItemWatch } from "@/modules/notifications/watching";

/**
 * Opens a notice from the list: marks it read and goes where it leads (D18). Always a POST, so
 * loading or prefetching the list changes nothing. A notice that is gone returns to the list.
 */
export async function openNotificationAction(form: FormData): Promise<void> {
  let path = "/notifications";
  const state = await runAction(async (actor) => {
    path = (await openNotification(getDatabase(), actor, text(form, "notificationId"))).path;
    return { message: "" };
  });
  if (state.status !== "done") path = "/notifications";
  redirect(path);
}

export async function markReadAction(_previous: ActionState, form: FormData) {
  return runAction(async (actor) => {
    await markNotificationRead(getDatabase(), actor, text(form, "notificationId"));
    revalidatePath("/", "layout");
    return { message: "Marked read." };
  });
}

export async function markAllReadAction() {
  return runAction(async (actor) => {
    await markAllRead(getDatabase(), actor);
    revalidatePath("/", "layout");
    return { message: "All marked read." };
  });
}

export async function savePreferencesAction(_previous: ActionState, form: FormData) {
  return runAction(async (actor) => {
    await setMyPreferences(getDatabase(), actor, {
      autoWatch: text(form, "autoWatch") === "on",
      email: Object.fromEntries(EMAIL_CHOICES.map((choice) => [choice, text(form, `email-${choice}`) === "on"])) as Record<
        (typeof EMAIL_CHOICES)[number],
        boolean
      >,
    });
    revalidatePath("/account/notifications");
    return { message: "Saved." };
  });
}

/** Watching or unwatching an item for oneself (D1, D3). */
export async function setWatchAction(_previous: ActionState, form: FormData) {
  return runAction(async (actor) => {
    const watching = text(form, "watching") === "true";
    await setItemWatch(getDatabase(), actor, { itemId: text(form, "itemId"), watching });
    revalidatePath("/", "layout");
    return { message: watching ? "You're watching this item." : "You stopped watching this item." };
  });
}
