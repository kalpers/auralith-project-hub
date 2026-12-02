import NextAuth from "next-auth";
import type { NextRequest } from "next/server";

import { assertSameOrigin } from "@/http/request-origin";
import { createRequestId, errorResponse } from "@/infrastructure/errors/error-response";
import { createAuthOptions } from "@/modules/auth/auth-options";

type Context = { params: Promise<{ nextauth: string[] }> };

async function handle(request: NextRequest, context: Context): Promise<Response> {
  try {
    if (request.method === "POST") assertSameOrigin(request.headers);
    return await NextAuth(request as never, context as never, createAuthOptions());
  } catch (error) {
    return errorResponse(error, createRequestId());
  }
}

export { handle as GET, handle as POST };
