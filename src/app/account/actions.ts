"use server";

import { revalidatePath } from "next/cache";
import { renderSVG } from "uqr";
import { z } from "zod";

import { getDatabase } from "@/db";
import type { ActionState } from "@/http/action-state";
import { runAction, text } from "@/http/run-action";
import {
  changeMyName,
  changeMyPassword,
  confirmTwoStep,
  dismissNotice,
  endMyOtherSessions,
  endMySession,
  removeMyTwoStep,
  renewRecoveryCodes,
  setMyAppearance,
  startTwoStep,
  type Appearance,
} from "@/modules/auth/account";
import { removeMyPhoto, setMyTitle } from "@/modules/organization/profiles";
import { nameInput } from "@/modules/organization/user-input";

const password = z.string().min(1).max(1000);
const wrongPassword = { validation_failed: "Your current password isn't right, or is locked for now." };

export async function setAppearanceAction(_previous: ActionState, form: FormData) {
  return runAction(async (actor) => {
    await setMyAppearance(getDatabase(), actor, text(form, "appearance") as Appearance);
    revalidatePath("/", "layout");
    return { message: "Appearance saved." };
  });
}

export async function changeNameAction(_previous: ActionState, form: FormData) {
  return runAction(async (actor) => {
    await changeMyName(getDatabase(), actor, nameInput.parse(text(form, "name")));
    revalidatePath("/account");
    return { message: "Name saved." };
  });
}

export async function setTitleAction(_previous: ActionState, form: FormData) {
  return runAction(
    async (actor) => {
      await setMyTitle(getDatabase(), actor, text(form, "title"));
      revalidatePath("/account");
      return { message: "Title saved." };
    },
    { validation_failed: "Use up to 100 characters." },
  );
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars -- a form action takes the previous state
export async function removePhotoAction(_previous: ActionState) {
  return runAction(async (actor) => {
    await removeMyPhoto(getDatabase(), actor);
    revalidatePath("/", "layout");
    return { message: "Photo removed." };
  });
}

export async function changePasswordAction(_previous: ActionState, form: FormData) {
  return runAction(async (actor) => {
    await changeMyPassword(getDatabase(), actor, {
      currentPassword: password.parse(text(form, "currentPassword")),
      newPassword: password.parse(text(form, "newPassword")),
    });
    revalidatePath("/account");
    return { message: "Password changed. Other sessions were signed out." };
  }, wrongPassword);
}

export async function startTwoStepAction(_previous: ActionState, form: FormData) {
  return runAction(async (actor) => {
    const { secret, uri } = await startTwoStep(
      getDatabase(),
      actor,
      password.parse(text(form, "currentPassword")),
    );
    const image = `data:image/svg+xml;base64,${Buffer.from(renderSVG(uri)).toString("base64")}`;
    return {
      message: "Scan this with your authenticator app, then enter a code below.",
      setup: { image, secret },
    };
  }, wrongPassword);
}

export async function confirmTwoStepAction(_previous: ActionState, form: FormData) {
  // The page isn't reloaded here, so the recovery codes stay on screen.
  return runAction(
    async (actor) => ({
      message: "Two-step sign-in is on.",
      codes: await confirmTwoStep(
        getDatabase(),
        actor,
        z.string().max(20).parse(text(form, "code")),
      ),
    }),
    { validation_failed: "That code isn't right. Try the next one." },
  );
}

export async function renewRecoveryCodesAction(_previous: ActionState, form: FormData) {
  return runAction(
    async (actor) => ({
      message: "Your old recovery codes no longer work.",
      codes: await renewRecoveryCodes(
        getDatabase(),
        actor,
        password.parse(text(form, "currentPassword")),
      ),
    }),
    wrongPassword,
  );
}

export async function removeTwoStepAction(_previous: ActionState, form: FormData) {
  return runAction(async (actor) => {
    await removeMyTwoStep(getDatabase(), actor, password.parse(text(form, "currentPassword")));
    revalidatePath("/account");
    return { message: "Two-step sign-in is off." };
  }, wrongPassword);
}

export async function endSessionAction(_previous: ActionState, form: FormData) {
  return runAction(async (actor) => {
    await endMySession(getDatabase(), actor, z.uuid().parse(text(form, "sessionId")));
    revalidatePath("/account");
    return { message: "Session ended." };
  });
}

export async function endOtherSessionsAction() {
  return runAction(async (actor) => {
    await endMyOtherSessions(getDatabase(), actor);
    revalidatePath("/account");
    return { message: "Other sessions were signed out." };
  });
}

export async function dismissNoticeAction(_previous: ActionState, form: FormData) {
  return runAction(async (actor) => {
    await dismissNotice(getDatabase(), actor, z.uuid().parse(text(form, "noticeId")));
    revalidatePath("/", "layout");
    return { message: "Dismissed." };
  });
}
