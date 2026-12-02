type LogFields = {
  requestId?: string;
  event?: string;
  eventId?: string;
  /** A background job's ID and kind. */
  jobId?: string;
  kind?: string;
  error?: unknown;
};

const SAFE_TOKEN = /^[A-Za-z0-9_]{1,100}$/;
// Event and job kind names, such as `test.sent` or `items.bulk-edit`.
const SAFE_NAME = /^[a-z0-9][a-z0-9.-]{0,99}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const FRAME = /^\s+at .+:\d+:\d+\)?$/;

function safeToken(value: unknown): string | undefined {
  return typeof value === "string" && SAFE_TOKEN.test(value) ? value : undefined;
}

function safe(value: string | undefined, pattern: RegExp): string | undefined {
  if (value === undefined) return undefined;
  return pattern.test(value) ? value : "unreadable";
}

function stackFrames(error: Error): string[] | undefined {
  // A stack begins with the message, which may hold row values over several lines.
  const { message, stack } = error;
  const start = stack?.indexOf(message) ?? -1;
  if (!stack || start === -1) return undefined;

  return stack
    .slice(start + message.length)
    .split("\n")
    .filter((line) => FRAME.test(line))
    .slice(0, 20)
    .map((line) => line.trim());
}

/** Describes an error without its message, SQL, parameters or PostgreSQL detail text (D12). */
export function describeError(error: unknown, depth = 0): Record<string, unknown> {
  if (!(error instanceof Error)) return { type: typeof error };

  const source = error as Error & { code?: unknown; constraint_name?: unknown; variables?: unknown };
  const variables = Array.isArray(source.variables)
    ? source.variables.map(safeToken).filter(Boolean)
    : undefined;

  return {
    type: safeToken(error.constructor.name) ?? "Error",
    code: safeToken(source.code),
    constraint: safeToken(source.constraint_name),
    variables,
    frames: stackFrames(error),
    cause: error.cause !== undefined && depth < 3 ? describeError(error.cause, depth + 1) : undefined,
  };
}

/** One JSON line. Only these fields are written, whatever else the caller passes. */
export function formatLogLine(level: "info" | "warn" | "error", message: string, fields: LogFields): string {
  const { requestId, event, eventId, jobId, kind, error } = fields;
  return JSON.stringify({
    time: new Date().toISOString(),
    level,
    message,
    requestId: safe(requestId, UUID),
    event: safe(event, SAFE_NAME),
    eventId: safe(eventId, UUID),
    jobId: safe(jobId, UUID),
    kind: safe(kind, SAFE_NAME),
    error: error === undefined ? undefined : describeError(error),
  });
}

/** Messages are fixed text. Never put values in them. */
export const logger = {
  info: (message: string, fields: LogFields = {}) =>
    console.log(formatLogLine("info", message, fields)),
  warn: (message: string, fields: LogFields = {}) =>
    console.warn(formatLogLine("warn", message, fields)),
  error: (message: string, fields: LogFields = {}) =>
    console.error(formatLogLine("error", message, fields)),
};
