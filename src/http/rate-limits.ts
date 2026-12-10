import { headers } from "next/headers";

import { clientAddress } from "@/infrastructure/rate-limit/client-address";
import {
  enforceLimit,
  RateLimitedError,
  type AddressLimit,
  type PersonLimit,
} from "@/infrastructure/rate-limit/rate-limit";
import type { Actor } from "@/modules/permissions/authorize";

/**
 * The limits for one request at the HTTP boundary (Phase 20 D13): a person's own limits, or for
 * someone signed out, the address limit given. A limit never replaces a permission
 * check, and refusing says nothing about what was asked for.
 */
export function limitRequest(
  headers: Headers,
  actor: Actor | null,
  limits: { person?: PersonLimit; signedOut?: AddressLimit } = {},
): void {
  if (actor) {
    const subject = { userId: actor.userId, address: clientAddress(headers) };
    enforceLimit("request", subject);
    if (limits.person && limits.person !== "request") enforceLimit(limits.person, subject);
  } else if (limits.signedOut) {
    // Other signed-out requests are counted by the proxy's address limit only.
    enforceLimit(limits.signedOut, { address: clientAddress(headers) });
  }
}

/** "in 3 minutes", for messages on forms. */
export function waitText(seconds: number): string {
  const minutes = Math.ceil(seconds / 60);
  return minutes <= 1 ? "in a minute" : `in ${minutes} minutes`;
}

/**
 * For screens that run costly work as they draw, such as search: the seconds to wait, or 0. A
 * screen can't answer 429, so it shows a notice instead of the results.
 */
export async function screenLimitWait(actor: Actor, limit: PersonLimit): Promise<number> {
  try {
    limitRequest(await headers(), actor, { person: limit });
    return 0;
  } catch (error) {
    if (error instanceof RateLimitedError) return error.retryAfterSeconds;
    throw error;
  }
}
