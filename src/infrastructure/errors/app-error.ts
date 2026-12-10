export const ERROR_CODES = {
  validation_failed: { status: 400, message: "The request is not valid." },
  unauthenticated: { status: 401, message: "Sign in to continue." },
  forbidden: { status: 403, message: "You can't do this." },
  not_found: { status: 404, message: "Not found or no access." },
  conflict: { status: 409, message: "This was changed elsewhere. Reload and try again." },
  // Phase 18 D2: every change in an archived project is refused with this one message.
  archived: { status: 409, message: "This project is archived, so it can't be changed. A project administrator can restore it." },
  // Phase 18 D13: moving or cloning into a project that can't take the item as it is.
  not_possible: { status: 422, message: "This can't be done as asked. Check the details and try again." },
  // Files (Phase 11 D7, D10, D11).
  too_large: { status: 413, message: "This file is too large." },
  too_many: { status: 429, message: "Too many uploads at once. Wait for one to finish." },
  too_many_files: { status: 409, message: "This item has as many attachments as it can hold." },
  infected: { status: 422, message: "This file was refused, because it may hold a virus." },
  scanner_unavailable: { status: 503, message: "Files can't be checked for viruses now. Try again later." },
  storage_unavailable: { status: 503, message: "Files can't be reached now. Try again later." },
  // Phase 20 D14: a request over one of its rate limits.
  rate_limited: { status: 429, message: "Too many requests. Wait a little, then try again." },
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
