import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { decode } from "next-auth/jwt";
import { cache } from "react";

import { getDatabase } from "@/db";
import { AppError } from "@/infrastructure/errors/app-error";
import { createRequestId } from "@/infrastructure/errors/error-response";
import { getMyAccount } from "@/modules/auth/account";
import { sessionCookieName, sessionSecret } from "@/modules/auth/auth-options";
import { resolveSession } from "@/modules/auth/sessions";
import type { Actor } from "@/modules/permissions/authorize";

/** Who the session cookie belongs to. Commands check it again in their own transaction. */
export const getCurrentActor = cache(async (): Promise<Actor | null> => {
  const cookie = (await cookies()).get(sessionCookieName())?.value;
  if (!cookie) return null;

  let sessionToken: unknown;
  try {
    sessionToken = (await decode({ token: cookie, secret: sessionSecret() }))?.sessionToken;
  } catch {
    return null;
  }
  if (typeof sessionToken !== "string") return null;

  const live = await resolveSession(getDatabase(), sessionToken);
  return live ? { ...live, requestId: createRequestId() } : null;
});

/** For pages. Sends people who aren't signed in, or must set up two-step sign-in, elsewhere. */
export const requirePageAccount = cache(async () => {
  const actor = await getCurrentActor();
  if (!actor) redirect("/sign-in");
  const account = await loadForPage(() => getMyAccount(getDatabase(), actor));
  if (account.mustSetUpTwoStep) redirect("/two-step-setup");
  return { actor, account };
});

/** Missing and refused pages look the same. */
export async function loadForPage<T>(load: () => Promise<T>): Promise<T> {
  let code: string;
  try {
    return await load();
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    code = error.code;
  }
  if (code === "unauthenticated") redirect("/sign-in");
  notFound();
}
