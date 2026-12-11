import { NextResponse, type NextRequest } from "next/server";

import { getEnv } from "@/config/env";
import { isSecureSite } from "@/config/runtime";
import { createRequestId, errorResponse } from "@/infrastructure/errors/error-response";
import { clientAddress } from "@/infrastructure/rate-limit/client-address";
import { enforceLimit } from "@/infrastructure/rate-limit/rate-limit";

import { contentSecurityPolicy, STRICT_TRANSPORT_SECURITY } from "./http/security-headers";

/**
 * Runs before every request but static files (Phase 20 D13, D17, D18): the per-address limit, a
 * fresh nonce and Content Security Policy for screens, and HSTS over HTTPS. Runs in the web
 * process, so it shares the in-memory limits with route handlers and actions.
 */
export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  // The webhook receiver has its own limit, as GitHub sends from many shared addresses (Phase 23 D23).
  if (pathname !== "/api/health" && pathname !== "/api/integrations/github/webhook") {
    try {
      enforceLimit("address", { address: clientAddress(request.headers) });
    } catch (error) {
      return errorResponse(error, createRequestId());
    }
  }

  const requestHeaders = new Headers(request.headers);
  let policy: string | undefined;
  // Route handlers set their own policy (file downloads are sandboxed); screens get this one.
  if (!pathname.startsWith("/api/")) {
    const nonce = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64");
    policy = contentSecurityPolicy({
      nonce,
      development: getEnv().NODE_ENV === "development",
    });
    // Next.js reads the nonce from the request's policy as it renders.
    requestHeaders.set("Content-Security-Policy", policy);
  }

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  if (policy) response.headers.set("Content-Security-Policy", policy);
  if (isSecureSite()) response.headers.set("Strict-Transport-Security", STRICT_TRANSPORT_SECURITY);
  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|icon.svg|favicon.ico).*)"],
};
