import { DrizzleQueryError } from "drizzle-orm";
import { expect, it } from "vitest";

import { parseEnv } from "@/config/env";

import { formatLogLine } from "./logger";

const SECRET = "hunter2-secret";
const REQUEST_ID = "7d0f6f0e-6f0c-4a53-9d8d-0a4f3cf7f1c1";

function postgresError() {
  return Object.assign(new Error(`duplicate key ${SECRET}`), {
    code: "23505",
    constraint_name: "users_email_unique",
    detail: `Key (email)=(${SECRET}) already exists`,
    query: `select '${SECRET}'`,
    parameters: [SECRET],
  });
}

it("logs a database error without its message, SQL, parameters or detail", () => {
  const error = new DrizzleQueryError(`insert '${SECRET}'`, [SECRET], postgresError());
  const line = formatLogLine("error", "Request failed", { requestId: REQUEST_ID, error });

  expect(line).not.toContain(SECRET);
  const parsed = JSON.parse(line);
  expect(parsed).toMatchObject({
    level: "error",
    requestId: REQUEST_ID,
    error: {
      type: "DrizzleQueryError",
      cause: { code: "23505", constraint: "users_email_unique" },
    },
  });
  expect(parsed.error.frames.length).toBeGreaterThan(0);
});

it("does not treat a message that looks like a stack frame as one", () => {
  const error = new Error(`first\n    at ${SECRET} (file.ts:1:1)`);
  expect(formatLogLine("error", "Failed", { error })).not.toContain(SECRET);
});

it("omits frames when the message was changed after the error was made", () => {
  const error = new Error(`first\n    at ${SECRET} (file.ts:1:1)`);
  error.message = "changed later";
  expect(formatLogLine("error", "Failed", { error })).not.toContain(SECRET);
});

it("drops unsafe codes, unknown fields and values that are not errors", () => {
  const error = Object.assign(new Error("x"), { code: `bad ${SECRET}` });
  const fields = { error, password: SECRET };
  expect(formatLogLine("error", "Failed", fields)).not.toContain(SECRET);
  expect(formatLogLine("error", "Failed", { error: SECRET })).not.toContain(SECRET);
});

it("names invalid configuration variables", () => {
  let error: unknown;
  try {
    parseEnv({
      DATABASE_URL: SECRET,
      APP_BASE_URL: "http://127.0.0.1",
      APP_SECRET: "A".repeat(44),
      FILE_DIRECTORY: ".local/files",
    });
  } catch (caught) {
    error = caught;
  }
  const line = formatLogLine("error", "Failed", { error });
  expect(JSON.parse(line).error.variables).toEqual(["DATABASE_URL"]);
  expect(line).not.toContain(SECRET);
});

it("writes only well-formed IDs and names", () => {
  const line = formatLogLine("info", "Done", {
    requestId: SECRET,
    event: `test.sent ${SECRET}`,
    eventId: REQUEST_ID,
    jobId: SECRET,
    kind: "items.bulk-edit",
  });
  expect(line).not.toContain(SECRET);
  expect(JSON.parse(line)).toMatchObject({
    requestId: "unreadable",
    event: "unreadable",
    eventId: REQUEST_ID,
    jobId: "unreadable",
    kind: "items.bulk-edit",
  });
});
