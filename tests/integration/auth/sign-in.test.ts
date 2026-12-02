import { randomUUID } from "node:crypto";

import { eq, sql } from "drizzle-orm";
import { expect, it } from "vitest";

import { getDatabase } from "@/db";
import { users, userSessions } from "@/db/schema";
import { resolveSession } from "@/modules/auth/sessions";
import { checkCurrentPassword, signIn } from "@/modules/auth/sign-in";

import {
  auditOf,
  createUser,
  enableTwoStep,
  loadUser,
  PASSWORD,
  startSession,
} from "../../helpers/accounts";
import { currentCode } from "../../helpers/two-step-code";

const attempt = (email: string, password = PASSWORD, code?: string) =>
  signIn(getDatabase(), { email, password, code, requestId: randomUUID() });

it("signs in with a live session, whatever the case of the address", async () => {
  const user = await createUser();
  const result = await attempt(` ${user.email.toUpperCase()} `);
  if (result.status !== "signed-in") throw new Error(result.status);
  expect(await resolveSession(getDatabase(), result.sessionToken)).toMatchObject({
    userId: user.id,
  });
  expect(await auditOf(user.id)).toEqual(["auth.signed-in"]);
});

it("refuses wrong, unknown, invited and deactivated alike", async () => {
  const user = await createUser();
  const invited = await createUser({ status: "invited" });
  const deactivated = await createUser({ status: "deactivated" });
  for (const result of [
    await attempt(user.email, "wrong password here"),
    await attempt("nobody@example.com"),
    await attempt(invited.email),
    await attempt(deactivated.email),
  ]) {
    expect(result).toEqual({ status: "refused" });
  }
  expect(await auditOf(user.id)).toEqual(["auth.sign-in-failed"]);
});

it("locks after five failures, for longer each time, and refuses the right password", async () => {
  const user = await createUser();
  for (let i = 0; i < 5; i += 1) await attempt(user.email, "wrong password here");
  expect(await attempt(user.email)).toEqual({ status: "refused" });
  const first = await loadUser(user.id);
  expect(first.lockCount).toBe(1);
  expect((first.lockedUntil!.getTime() - Date.now()) / 60_000).toBeCloseTo(15, 0);
  expect((await auditOf(user.id)).filter((event) => event === "auth.locked")).toHaveLength(1);

  await getDatabase()
    .update(users)
    .set({ lockedUntil: sql`clock_timestamp() - interval '1 second'` })
    .where(eq(users.id, user.id));
  for (let i = 0; i < 5; i += 1) await attempt(user.email, "wrong password here");
  const second = await loadUser(user.id);
  expect((second.lockedUntil!.getTime() - Date.now()) / 60_000).toBeCloseTo(30, 0);
});

it("allows only five guesses even when they arrive together", async () => {
  const user = await createUser();
  await Promise.all(Array.from({ length: 20 }, () => attempt(user.email, "wrong password here")));
  expect(
    (await auditOf(user.id)).filter((event) => event === "auth.sign-in-failed"),
  ).toHaveLength(5);
  expect((await loadUser(user.id)).lockCount).toBe(1);
});

it("clears failures after a correct sign-in, even on the fifth attempt", async () => {
  const user = await createUser();
  for (let i = 0; i < 4; i += 1) await attempt(user.email, "wrong password here");
  expect((await attempt(user.email)).status).toBe("signed-in");
  expect(await loadUser(user.id)).toMatchObject({
    failedAttempts: 0,
    lockCount: 0,
    lockedUntil: null,
  });
});

it("asks for a code only when the password is right, without counting it as a failure", async () => {
  const user = await createUser();
  await enableTwoStep(user);
  expect(await attempt(user.email, "wrong password here")).toEqual({ status: "refused" });
  for (let i = 0; i < 6; i += 1) {
    expect(await attempt(user.email)).toEqual({ status: "code-needed" });
  }
  expect(await loadUser(user.id)).toMatchObject({ failedAttempts: 1, lockedUntil: null });
});

it("releases a lock that only the unfinished sign-in itself caused", async () => {
  const user = await createUser();
  await enableTwoStep(user);
  for (let i = 0; i < 4; i += 1) await attempt(user.email, "wrong password here");
  expect(await attempt(user.email)).toEqual({ status: "code-needed" });
  expect(await loadUser(user.id)).toMatchObject({ failedAttempts: 4, lockCount: 0, lockedUntil: null });
});

it("accepts a code once, even when used simultaneously", async () => {
  const user = await createUser();
  const { secret } = await enableTwoStep(user);
  const code = currentCode(secret);
  const results = await Promise.all([1, 2, 3].map(() => attempt(user.email, PASSWORD, code)));
  expect(results.filter(({ status }) => status === "signed-in")).toHaveLength(1);
  expect((await attempt(user.email, PASSWORD, code)).status).toBe("refused");
});

it("accepts each recovery code once, even when used simultaneously", async () => {
  const user = await createUser();
  const { recoveryCodes } = await enableTwoStep(user);
  expect(recoveryCodes).toHaveLength(10);
  const results = await Promise.all(
    [1, 2, 3].map(() => attempt(user.email, PASSWORD, recoveryCodes[0])),
  );
  expect(results.filter(({ status }) => status === "signed-in")).toHaveLength(1);
  expect((await attempt(user.email, PASSWORD, recoveryCodes[1])).status).toBe("signed-in");
});

it("locks after wrong codes", async () => {
  const user = await createUser();
  await enableTwoStep(user);
  for (let i = 0; i < 5; i += 1) await attempt(user.email, PASSWORD, "not a code");
  expect((await loadUser(user.id)).lockCount).toBe(1);
});

it("doesn't accept another user's secret", async () => {
  const [first, second] = [await createUser(), await createUser()];
  const { secret } = await enableTwoStep(first);
  await enableTwoStep(second);
  expect((await attempt(second.email, PASSWORD, currentCode(secret))).status).toBe("refused");
});

it("limits checks of the current password too", async () => {
  const user = await createUser();
  const check = (password: string) =>
    checkCurrentPassword(getDatabase(), user.id, password, randomUUID());
  expect(await check(PASSWORD)).toBe(true);
  for (let i = 0; i < 5; i += 1) expect(await check("wrong password here")).toBe(false);
  expect(await check(PASSWORD)).toBe(false);
});

it.each([
  ["ended", { endedAt: new Date() }],
  ["past its limit", { expiresAt: sql`clock_timestamp() - interval '1 second'` }],
  ["unused for 7 days", { lastUsedAt: sql`clock_timestamp() - interval '7 days 1 second'` }],
])("refuses a session that is %s", async (_name, change) => {
  const token = await startSession(await createUser());
  const live = await resolveSession(getDatabase(), token);
  await getDatabase().update(userSessions).set(change).where(eq(userSessions.id, live!.sessionId));
  expect(await resolveSession(getDatabase(), token)).toBeUndefined();
});

it("records use of a session and stores no readable token", async () => {
  const token = await startSession(await createUser());
  const live = await resolveSession(getDatabase(), token);
  const load = async () =>
    (
      await getDatabase().select().from(userSessions).where(eq(userSessions.id, live!.sessionId))
    )[0];
  await getDatabase()
    .update(userSessions)
    .set({ lastUsedAt: sql`clock_timestamp() - interval '1 day'` })
    .where(eq(userSessions.id, live!.sessionId));
  await resolveSession(getDatabase(), token);
  const row = await load();
  expect(Date.now() - row.lastUsedAt.getTime()).toBeLessThan(60_000);
  expect(JSON.stringify(row)).not.toContain(token);
});
