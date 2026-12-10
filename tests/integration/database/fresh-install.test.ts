import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";

import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, expect, it } from "vitest";

import { npmCliPath, toolEnv } from "@/config/tooling-env";
import * as schema from "@/db/schema";
import { completeLink } from "@/modules/auth/account-links";
import { signIn } from "@/modules/auth/sign-in";

import { createEmptyTestDatabase, siblingTestDatabase } from "../../helpers/test-database";

/**
 * Phase 21 D14a: the installation steps of `README.md` 11, run as their real npm scripts on an
 * empty database, end with an administrator who can sign in. In its own database beside the test one.
 */
const run = promisify(execFile);
const urls = siblingTestDatabase("install");
/** npm's own script, run by this Node, so no shell is needed on any platform. */
const npmCli = npmCliPath();
const PASSWORD = "a fresh install password 21";
let runtime: postgres.Sql;

/** Runs an npm script against the install database only, as a person would in a terminal. */
async function npmRun(script: string, ...args: string[]): Promise<string> {
  const { stdout } = await run(process.execPath, [npmCli, "run", "--silent", script, ...(args.length ? ["--", ...args] : [])], {
    env: toolEnv({ DATABASE_URL: urls.runtimeUrl, MIGRATION_DATABASE_URL: urls.ownerUrl, SMTP_HOST: "" }),
    timeout: 180_000,
  });
  return stdout;
}

beforeAll(async () => {
  await createEmptyTestDatabase(urls.ownerUrl);
}, 60_000);

afterAll(async () => {
  await runtime?.end();
});

it("migrates, seeds, makes the first administrator and lets them sign in", async () => {
  await npmRun("db:migrate");
  // A second run changes nothing and still succeeds.
  await npmRun("db:migrate");
  await npmRun("db:seed");
  await npmRun("db:seed");
  const email = `first-${randomUUID().slice(0, 8)}@example.com`;
  const printed = await npmRun("admin:create", "--email", email, "--name", "First Admin");
  const link = /\/invitation#(\S+)|\/reset\/complete#(\S+)/.exec(printed);
  expect(link).not.toBeNull();
  const token = link![1] ?? link![2];

  runtime = postgres(urls.runtimeUrl, { max: 2, onnotice: () => {} });
  const database = drizzle(runtime, { schema });
  await completeLink(database, {
    purpose: link![1] ? "invitation" : "reset",
    token,
    password: PASSWORD,
    emailEnabled: false,
    requestId: randomUUID(),
  });
  const result = await signIn(database, { email, password: PASSWORD, requestId: randomUUID() });
  expect(result.status).toBe("signed-in");

  // A second administrator from the same command is refused.
  await expect(npmRun("admin:create", "--email", `second-${email}`, "--name", "Second")).rejects.toThrow();
}, 600_000);
