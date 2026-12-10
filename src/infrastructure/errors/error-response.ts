import { z } from "zod";

import { logger } from "@/infrastructure/logging/logger";

import { AppError, ERROR_CODES, type ErrorCode } from "./app-error";

/** Always made by the server. An ID sent by the client is never used. */
export function createRequestId(): string {
  return crypto.randomUUID();
}

function codeFor(error: unknown): ErrorCode {
  if (error instanceof AppError) return error.code;
  if (error instanceof z.ZodError) return "validation_failed";
  return "internal_error";
}

/** Turns any error into the structured response (README 9), logging unexpected ones. */
export function errorResponse(error: unknown, requestId: string): Response {
  const code = codeFor(error);
  const { status, message } = ERROR_CODES[code];

  if (code === "internal_error") logger.error("Request failed", { requestId, error });

  // Set by RateLimitedError (Phase 20 D14), without importing it here.
  const retryAfter = (error as { retryAfterSeconds?: unknown } | null)?.retryAfterSeconds;
  return Response.json(
    { error: { code, message, requestId } },
    { status, headers: typeof retryAfter === "number" ? { "Retry-After": String(retryAfter) } : undefined },
  );
}
