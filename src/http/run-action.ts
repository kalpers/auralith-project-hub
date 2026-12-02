import { headers } from "next/headers";

import { appUrl } from "@/config/runtime";
import { AppError, ERROR_CODES } from "@/infrastructure/errors/app-error";
import { createRequestId, errorResponse } from "@/infrastructure/errors/error-response";
import { PASSWORD_REFUSALS, PasswordRefusedError } from "@/modules/auth/password-rules";
import type { Actor } from "@/modules/permissions/authorize";

import type { ActionState } from "./action-state";
import { getCurrentActor } from "./current-actor";
import { assertSameOrigin } from "./request-origin";

type Outcome = Omit<Extract<ActionState, { status: "done" }>, "status">;

/** Runs a form action: checks its origin, finds the actor and turns errors into safe messages. */
export async function runAction(
  work: (actor: Actor | null, requestId: string) => Promise<Outcome>,
  messages: Partial<Record<keyof typeof ERROR_CODES, string>> = {},
): Promise<ActionState> {
  let requestId = createRequestId();
  try {
    assertSameOrigin(await headers());
    const actor = await getCurrentActor();
    requestId = actor?.requestId ?? requestId;
    const outcome = await work(actor, requestId);
    return { status: "done", ...outcome, link: outcome.link && appUrl(outcome.link) };
  } catch (error) {
    if (error instanceof PasswordRefusedError) {
      return { status: "failed", message: PASSWORD_REFUSALS[error.reason] };
    }
    const { code, message } = (await errorResponse(error, requestId).json()).error as {
      code: keyof typeof ERROR_CODES;
      message: string;
    };
    const known = error instanceof AppError || code === "validation_failed";
    return {
      status: "failed",
      message: (known && messages[code]) || (known ? message : `${message} (${requestId})`),
    };
  }
}

export function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === "string" ? value : "";
}
