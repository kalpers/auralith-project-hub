import { headers } from "next/headers";

import { appUrl } from "@/config/runtime";
import { AppError, ERROR_CODES } from "@/infrastructure/errors/app-error";
import { createRequestId, errorResponse } from "@/infrastructure/errors/error-response";
import { RateLimitedError, type PersonLimit } from "@/infrastructure/rate-limit/rate-limit";
import { PASSWORD_REFUSALS, PasswordRefusedError } from "@/modules/auth/password-rules";
import type { Actor } from "@/modules/permissions/authorize";

import type { ActionState } from "./action-state";
import { getCurrentActor } from "./current-actor";
import { limitRequest, waitText } from "./rate-limits";
import { assertSameOrigin } from "./request-origin";

type Outcome = Omit<Extract<ActionState, { status: "done" }>, "status">;

/** Runs a form action: checks its origin, finds the actor and turns errors into safe messages. */
export async function runAction(
  work: (actor: Actor | null, requestId: string) => Promise<Outcome>,
  messages: Partial<Record<keyof typeof ERROR_CODES, string>> = {},
  limits: { person?: PersonLimit } = {},
): Promise<ActionState> {
  let requestId = createRequestId();
  try {
    const sent = await headers();
    assertSameOrigin(sent);
    const actor = await getCurrentActor();
    requestId = actor?.requestId ?? requestId;
    // Signed out, the only actions are the account link screens (16.1).
    limitRequest(sent, actor, { ...limits, signedOut: "account-links" });
    const outcome = await work(actor, requestId);
    return { status: "done", ...outcome, link: outcome.link && appUrl(outcome.link) };
  } catch (error) {
    if (error instanceof PasswordRefusedError) {
      return { status: "failed", message: PASSWORD_REFUSALS[error.reason] };
    }
    if (error instanceof RateLimitedError) {
      return {
        status: "failed",
        code: "rate_limited",
        message: `Too many attempts. Try again ${waitText(error.retryAfterSeconds)}.`,
      };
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

export type CallResult<T> = { ok: true; value: T } | { ok: false; message: string };

/**
 * Runs an action called from a client component, rather than a form: the same origin check and
 * safe messages as `runAction`, with a typed value.
 */
export async function runCall<T>(
  work: (actor: Actor | null) => Promise<T>,
  messages: Partial<Record<keyof typeof ERROR_CODES, string>> = {},
  limits: { person?: PersonLimit } = {},
): Promise<CallResult<T>> {
  let value: T | undefined;
  const state = await runAction(async (actor) => {
    value = await work(actor);
    return { message: "" };
  }, messages, limits);
  return state.status === "done"
    ? { ok: true, value: value as T }
    : { ok: false, message: state.status === "failed" ? state.message : "" };
}
