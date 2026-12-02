"use server";

import { z } from "zod";

import { isEmailEnabled } from "@/config/runtime";
import { getDatabase } from "@/db";
import type { ActionState } from "@/http/action-state";
import { runAction, text } from "@/http/run-action";
import { requestReset } from "@/modules/auth/account";
import { completeLink, type LinkPurpose } from "@/modules/auth/account-links";

const linkInput = z.object({
  token: z.string().max(100),
  password: z.string().max(1000),
});

function complete(purpose: LinkPurpose, form: FormData): Promise<ActionState> {
  return runAction(
    async (_actor, requestId) => {
      const input = linkInput.parse({
        token: text(form, "token"),
        password: text(form, "password"),
      });
      await completeLink(getDatabase(), {
        ...input,
        purpose,
        emailEnabled: isEmailEnabled(),
        requestId,
      });
      return { message: "Your password is set." };
    },
    { not_found: "This link isn't valid or has expired. Ask for a new one." },
  );
}

export async function acceptInvitationAction(_previous: ActionState, form: FormData) {
  return complete("invitation", form);
}

export async function completeResetAction(_previous: ActionState, form: FormData) {
  return complete("reset", form);
}

export async function requestResetAction(_previous: ActionState, form: FormData) {
  return runAction(async (_actor, requestId) => {
    await requestReset(getDatabase(), {
      email: z.string().max(254).parse(text(form, "email")),
      emailEnabled: isEmailEnabled(),
      requestId,
    });
    return {
      message:
        "If this address has an account and email is set up, a link is on its way. Otherwise, ask an administrator for one.",
    };
  });
}
