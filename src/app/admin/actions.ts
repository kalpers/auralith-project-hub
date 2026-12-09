"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { isEmailEnabled } from "@/config/runtime";
import { getDatabase, type Database } from "@/db";
import type { ActionState } from "@/http/action-state";
import { runAction, text } from "@/http/run-action";
import { MAX_UPLOAD_MEGABYTES, MIN_UPLOAD_MEGABYTES } from "@/modules/files/file-rules";
import { removeProfileItem } from "@/modules/organization/profiles";
import { sendTestEmail, updateSettings } from "@/modules/organization/settings";
import { emailInput, nameInput } from "@/modules/organization/user-input";
import {
  addAdmin,
  anonymizeUser,
  createResetLink,
  deactivateUser,
  inviteUser,
  reactivateUser,
  removeAdmin,
  removeUserTwoStep,
  renewInvitation,
  unlockUser,
  updateUser,
} from "@/modules/organization/users";
import type { Actor } from "@/modules/permissions/authorize";
import { SEARCH_LANGUAGES } from "@/modules/search/search-rules";

const version = z.coerce.number().int().positive();
const delivery = z.enum(["email", "shown"]);

const userId = (form: FormData) => z.uuid().parse(text(form, "userId"));
const linkMessage = (link?: string) => (link ? "Link created." : "The email will be sent shortly.");

function refresh(): void {
  revalidatePath("/admin", "layout");
}

export async function inviteUserAction(_previous: ActionState, form: FormData) {
  return runAction(
    async (actor) => {
      const { link } = await inviteUser(getDatabase(), actor, {
        email: emailInput.parse(text(form, "email")),
        name: nameInput.parse(text(form, "name")),
        delivery: delivery.parse(text(form, "delivery")),
        emailEnabled: isEmailEnabled(),
      });
      refresh();
      return { message: `Invited. ${linkMessage(link)}`, link };
    },
    { conflict: "This address already has an account, or email is off." },
  );
}

export async function renewInvitationAction(_previous: ActionState, form: FormData) {
  return runAction(async (actor) => {
    const { link } = await renewInvitation(getDatabase(), actor, {
      userId: userId(form),
      delivery: delivery.parse(text(form, "delivery")),
      emailEnabled: isEmailEnabled(),
    });
    return { message: linkMessage(link), link };
  });
}

export async function createResetLinkAction(_previous: ActionState, form: FormData) {
  return runAction(async (actor) => {
    const { link } = await createResetLink(getDatabase(), actor, {
      userId: userId(form),
      delivery: delivery.parse(text(form, "delivery")),
      emailEnabled: isEmailEnabled(),
    });
    return { message: linkMessage(link), link };
  });
}

export async function updateUserAction(_previous: ActionState, form: FormData) {
  return runAction(
    async (actor) => {
      await updateUser(getDatabase(), actor, {
        userId: userId(form),
        expectedVersion: version.parse(text(form, "version")),
        name: nameInput.parse(text(form, "name")),
        email: emailInput.parse(text(form, "email")),
        emailEnabled: isEmailEnabled(),
      });
      refresh();
      return { message: "Saved." };
    },
    { conflict: "The address is in use, or this user was changed elsewhere. Reload and try again." },
  );
}

function userAction(
  form: FormData,
  message: string,
  command: (database: Database, actor: Actor | null, id: string) => Promise<void>,
): Promise<ActionState> {
  return runAction(
    async (actor) => {
      await command(getDatabase(), actor, userId(form));
      refresh();
      return { message };
    },
    { conflict: "This can't be done now. There must always be an active administrator." },
  );
}

export async function unlockUserAction(_previous: ActionState, form: FormData) {
  return userAction(form, "Unlocked.", unlockUser);
}

export async function removeUserTwoStepAction(_previous: ActionState, form: FormData) {
  return userAction(form, "Two-step sign-in removed.", (database, actor, id) =>
    removeUserTwoStep(database, actor, { userId: id, emailEnabled: isEmailEnabled() }),
  );
}

export async function deactivateUserAction(_previous: ActionState, form: FormData) {
  return userAction(form, "Deactivated.", deactivateUser);
}

export async function reactivateUserAction(_previous: ActionState, form: FormData) {
  return userAction(form, "Reactivated.", reactivateUser);
}

export async function anonymizeUserAction(_previous: ActionState, form: FormData) {
  return userAction(form, "Anonymized.", anonymizeUser);
}

export async function addAdminAction(_previous: ActionState, form: FormData) {
  return userAction(form, "Made an administrator.", addAdmin);
}

export async function removeAdminAction(_previous: ActionState, form: FormData) {
  return userAction(form, "No longer an administrator.", removeAdmin);
}

export async function updateSettingsAction(_previous: ActionState, form: FormData) {
  return runAction(
    async (actor) => {
      await updateSettings(getDatabase(), actor, {
        name: nameInput.parse(text(form, "name")),
        requireTwoStep: text(form, "requireTwoStep") === "on",
        maxUploadMegabytes: z.coerce
          .number()
          .int()
          .min(MIN_UPLOAD_MEGABYTES)
          .max(MAX_UPLOAD_MEGABYTES)
          .parse(text(form, "maxUploadMegabytes")),
        timeZone: text(form, "timeZone").slice(0, 64),
        searchLanguage: z.enum(SEARCH_LANGUAGES).parse(text(form, "searchLanguage")),
        expectedVersion: version.parse(text(form, "version")),
      });
      refresh();
      return { message: "Saved." };
    },
    {
      conflict:
        "Set up two-step sign-in for yourself before requiring it. If you have, reload and try again.",
    },
  );
}

export async function sendTestEmailAction() {
  return runAction(
    async (actor) => {
      await sendTestEmail(getDatabase(), actor, isEmailEnabled());
      return { message: "The email will be sent shortly." };
    },
    { conflict: "Email is off." },
  );
}

/** Removes an unsuitable title or photo from someone's profile (Phase 17 D14). */
export async function removeProfileItemAction(_previous: ActionState, form: FormData) {
  return runAction(async (actor) => {
    await removeProfileItem(getDatabase(), actor, {
      userId: userId(form),
      item: z.enum(["title", "photo"]).parse(text(form, "item")),
    });
    revalidatePath("/", "layout");
    return { message: "Removed." };
  });
}
