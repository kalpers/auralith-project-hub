import type { NextAuthOptions } from "next-auth";
import CredentialsProvider from "next-auth/providers/credentials";
import { z } from "zod";

import { configureAuthUrl, isSecureSite, trustedProxyHops } from "@/config/runtime";
import { getDatabase } from "@/db";
import { createRequestId } from "@/infrastructure/errors/error-response";
import { logger } from "@/infrastructure/logging/logger";
import { addressFrom } from "@/infrastructure/rate-limit/client-address";
import { enforceLimit, RateLimitedError } from "@/infrastructure/rate-limit/rate-limit";

import { endMySession } from "./account";
import { deriveKey } from "./secrets";
import { resolveSession, SESSION_MAX_DAYS } from "./sessions";
import { signIn } from "./sign-in";

export const CODE_NEEDED = "code_needed";
export const SIGN_IN_LIMITED = "rate_limited";

const credentialsSchema = z.object({
  email: z.string().min(1).max(254),
  // Far above the longest allowed password, to bound the hashing work.
  password: z.string().min(1).max(1000),
  code: z.string().max(100).optional(),
});

export function sessionCookieName(): string {
  return isSecureSite() ? "__Host-auralith_projects.session" : "auralith_projects.session";
}

export function sessionSecret(): string {
  return deriveKey("session").toString("base64");
}

export function createAuthOptions(): NextAuthOptions {
  configureAuthUrl();
  const maxAge = SESSION_MAX_DAYS * 24 * 60 * 60;

  return {
    secret: sessionSecret(),
    useSecureCookies: isSecureSite(),
    session: { strategy: "jwt", maxAge },
    pages: { signIn: "/sign-in", signOut: "/sign-in", error: "/sign-in" },
    cookies: {
      sessionToken: {
        name: sessionCookieName(),
        options: { httpOnly: true, sameSite: "lax", path: "/", secure: isSecureSite() },
      },
    },
    logger: {
      // Auth.js passes messages and metadata that could hold anything.
      error: (_code, metadata) => {
        const error = metadata instanceof Error ? metadata : metadata.error;
        // Asking for a code is not a fault.
        if (!(error instanceof Error && [CODE_NEEDED, SIGN_IN_LIMITED].includes(error.message))) {
          logger.error("Sign-in library error", { error });
        }
      },
      warn: () => {},
      debug: () => {},
    },
    providers: [
      CredentialsProvider({
        credentials: { email: {}, password: {}, code: {} },
        async authorize(credentials, request) {
          // Per network address, before any work (Phase 20 D13). Account lockout still applies.
          const forwarded = request?.headers?.["x-forwarded-for"];
          try {
            enforceLimit("sign-in", {
              address: addressFrom(typeof forwarded === "string" ? forwarded : null, trustedProxyHops()),
            });
          } catch (error) {
            if (error instanceof RateLimitedError) throw new Error(SIGN_IN_LIMITED);
            throw error;
          }
          const input = credentialsSchema.safeParse(credentials);
          if (!input.success) return null;
          const result = await signIn(getDatabase(), {
            ...input.data,
            requestId: createRequestId(),
          });
          if (result.status === "code-needed") throw new Error(CODE_NEEDED);
          if (result.status === "refused") return null;
          return { id: result.userId, sessionToken: result.sessionToken };
        },
      }),
    ],
    callbacks: {
      // The token holds only the session's random ID, which is checked on every request.
      jwt: ({ token, user }) => ({
        sessionToken: user ? (user as { sessionToken?: string }).sessionToken : token.sessionToken,
      }),
      session: ({ session }) => ({ expires: session.expires }),
    },
    events: {
      async signOut({ token }) {
        if (typeof token?.sessionToken !== "string") return;
        const live = await resolveSession(getDatabase(), token.sessionToken);
        if (!live) return;
        await endMySession(
          getDatabase(),
          { ...live, requestId: createRequestId() },
          live.sessionId,
        );
      },
    },
  };
}
