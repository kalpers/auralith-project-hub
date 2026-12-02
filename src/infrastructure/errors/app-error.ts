export const ERROR_CODES = {
  validation_failed: { status: 400, message: "The request is not valid." },
  unauthenticated: { status: 401, message: "Sign in to continue." },
  forbidden: { status: 403, message: "You can't do this." },
  not_found: { status: 404, message: "Not found or no access." },
  conflict: { status: 409, message: "This was changed elsewhere. Reload and try again." },
  internal_error: { status: 500, message: "Something went wrong." },
} as const;

export type ErrorCode = keyof typeof ERROR_CODES;

/** An expected failure. Each code has one fixed message, so a response can't reveal more. */
export class AppError extends Error {
  constructor(
    readonly code: ErrorCode,
    options?: { cause?: unknown },
  ) {
    super(ERROR_CODES[code].message, options);
    this.name = "AppError";
  }
}
