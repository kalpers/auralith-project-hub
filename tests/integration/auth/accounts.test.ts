import { randomUUID } from "node:crypto";

import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { getDatabase } from "@/db";
import { accountLinks, accountNotices, organizationRoleAssignments, outboxEvents } from "@/db/schema";
import {
  changeMyPassword,
  confirmTwoStep,
  getMyAccount,
  getMyAppearance,
  removeMyTwoStep,
  renewRecoveryCodes,
  requestReset,
  setMyAppearance,
  startTwoStep,
  type Appearance,
} from "@/modules/auth/account";
import { completeLink, type LinkPurpose } from "@/modules/auth/account-links";
import { resolveSession } from "@/modules/auth/sessions";
import { signIn } from "@/modules/auth/sign-in";
import { updateSettings, getSettings } from "@/modules/organization/settings";
import {
  addAdmin,
  anonymizeUser,
  createFirstAdmin,
  createResetLink,
  deactivateUser,
  inviteUser,
  listUsers,
  reactivateUser,
  recoverAdmin,
  removeAdmin,
  removeUserTwoStep,
  renewInvitation,
  unlockUser,
  updateUser,
} from "@/modules/organization/users";
import type { Actor } from "@/modules/permissions/authorize";

import {
  actorFor,
  auditOf,
  clearAdmins,
  createUser,
  enableTwoStep,
  loadUser,
  PASSWORD,
  setRequireTwoStep,
  startSession,
} from "../../helpers/accounts";
import { currentCode } from "../../helpers/two-step-code";

const NEW_PASSWORD = "another good passphrase";
const tokenOf = (link: string | undefined) => link!.split("#")[1];
const complete = (purpose: LinkPurpose, token: string, password = NEW_PASSWORD) =>
  completeLink(getDatabase(), {
    purpose,
    token,
    password,
    emailEnabled: false,
    requestId: randomUUID(),
  });
const noticesOf = async (userId: string) =>
  (
    await getDatabase().select().from(accountNotices).where(eq(accountNotices.userId, userId))
  ).map((row) => row.kind);

let adminUser: Awaited<ReturnType<typeof createUser>>;
let admin: Actor;

beforeEach(async () => {
  await clearAdmins();
  adminUser = await createUser({ admin: true });
  admin = await actorFor(adminUser);
});
afterEach(() => setRequireTwoStep(false));

const invite = (email = `${randomUUID()}@example.com`) =>
  inviteUser(getDatabase(), admin, {
    email,
    name: "New Person",
    delivery: "shown",
    emailEnabled: false,
  });
const reset = (userId: string) =>
  createResetLink(getDatabase(), admin, { userId, delivery: "shown", emailEnabled: false });

describe("links", () => {
  it("invites and accepts once", async () => {
    const { userId, link } = await invite();
    await complete("invitation", tokenOf(link));
    expect((await loadUser(userId)).status).toBe("active");
    await expect(complete("invitation", tokenOf(link))).rejects.toMatchObject({
      code: "not_found",
    });
    expect(await auditOf(userId)).toEqual([
      "users.invited",
      "users.link-created",
      "users.invitation-accepted",
    ]);
  });

  it("works once even when used simultaneously", async () => {
    const { link } = await invite();
    const results = await Promise.allSettled(
      [1, 2, 3].map(() => complete("invitation", tokenOf(link))),
    );
    expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
  });

  it("stores no readable token, and refuses expired, cancelled and wrong-purpose links", async () => {
    const { userId, link } = await invite();
    const rows = () =>
      getDatabase().select().from(accountLinks).where(eq(accountLinks.userId, userId));
    expect(JSON.stringify(await rows())).not.toContain(tokenOf(link));
    await expect(complete("reset", tokenOf(link))).rejects.toThrow();

    const renewed = await renewInvitation(getDatabase(), admin, {
      userId,
      delivery: "shown",
      emailEnabled: false,
    });
    await expect(complete("invitation", tokenOf(link))).rejects.toThrow();
    await getDatabase()
      .update(accountLinks)
      .set({ expiresAt: sql`clock_timestamp() - interval '1 second'` })
      .where(eq(accountLinks.userId, userId));
    await expect(complete("invitation", tokenOf(renewed.link))).rejects.toThrow();
  });

  it("keeps the link when the password is refused", async () => {
    const { link } = await invite();
    await expect(complete("invitation", tokenOf(link), "short")).rejects.toMatchObject({
      reason: "too_short",
    });
    await complete("invitation", tokenOf(link));
  });

  it("refuses an address already in use", async () => {
    await expect(invite(adminUser.email)).rejects.toMatchObject({ code: "conflict" });
  });

  it("resets: ends sessions, unlocks, keeps two-step and tells the user", async () => {
    const user = await createUser();
    const { secret } = await enableTwoStep(user);
    const session = await startSession(user);
    const { link } = await reset(user.id);
    await complete("reset", tokenOf(link));

    expect(await resolveSession(getDatabase(), session)).toBeUndefined();
    const attempt = (code?: string) =>
      signIn(getDatabase(), {
        email: user.email,
        password: NEW_PASSWORD,
        code,
        requestId: randomUUID(),
      });
    expect((await attempt()).status).toBe("code-needed");
    expect((await attempt(currentCode(secret))).status).toBe("signed-in");
    expect(await noticesOf(user.id)).toEqual(["reset_link_created", "password_reset"]);
  });

  it("gives public reset requests the same result, and queues at most one email", async () => {
    const user = await createUser();
    const request = (email: string, emailEnabled = true) =>
      requestReset(getDatabase(), { email, emailEnabled, requestId: randomUUID() });
    const queued = async () =>
      (await getDatabase().select().from(outboxEvents)).filter(
        (row) => row.payload.userId === user.id,
      );
    await request(user.email, false);
    expect(await queued()).toHaveLength(0);
    expect(await request("nobody@example.com")).toBeUndefined();
    await Promise.all([request(user.email), request(user.email)]);
    expect(await queued()).toHaveLength(1);
    expect((await queued())[0].payload).toEqual({ userId: user.id });
  });

  it("refuses email delivery when email is off", async () => {
    const user = await createUser();
    await expect(
      createResetLink(getDatabase(), admin, {
        userId: user.id,
        delivery: "email",
        emailEnabled: false,
      }),
    ).rejects.toMatchObject({ code: "conflict" });
  });
});

describe("my account", () => {
  it("changes the password, ending other sessions and links but not this session", async () => {
    const user = await createUser();
    const actor = await actorFor(user);
    const other = await startSession(user);
    const { link } = await reset(user.id);
    await changeMyPassword(getDatabase(), actor, {
      currentPassword: PASSWORD,
      newPassword: NEW_PASSWORD,
    });
    expect(await resolveSession(getDatabase(), other)).toBeUndefined();
    expect((await getMyAccount(getDatabase(), actor)).sessions).toHaveLength(1);
    await expect(complete("reset", tokenOf(link))).rejects.toThrow();
  });

  it("needs the right current password", async () => {
    const actor = await actorFor(await createUser());
    await expect(
      changeMyPassword(getDatabase(), actor, {
        currentPassword: "wrong password here",
        newPassword: NEW_PASSWORD,
      }),
    ).rejects.toMatchObject({ code: "validation_failed" });
    await expect(startTwoStep(getDatabase(), actor, "wrong password here")).rejects.toThrow();
  });

  it("sets up, renews and removes two-step", async () => {
    const user = await createUser();
    const actor = await actorFor(user);
    const { secret, uri } = await startTwoStep(getDatabase(), actor, PASSWORD);
    expect(uri).toContain("otpauth://totp/");
    expect((await getMyAccount(getDatabase(), actor)).hasTwoStep).toBe(false);
    await expect(confirmTwoStep(getDatabase(), actor, "000")).rejects.toThrow();
    const codes = await confirmTwoStep(getDatabase(), actor, currentCode(secret));
    expect(await getMyAccount(getDatabase(), actor)).toMatchObject({
      hasTwoStep: true,
      unusedRecoveryCodes: 10,
    });
    await expect(startTwoStep(getDatabase(), actor, PASSWORD)).rejects.toMatchObject({
      code: "conflict",
    });
    const renewed = await renewRecoveryCodes(getDatabase(), actor, PASSWORD);
    expect(renewed).not.toContain(codes[0]);
    await removeMyTwoStep(getDatabase(), actor, PASSWORD);
    expect((await getMyAccount(getDatabase(), actor)).hasTwoStep).toBe(false);
  });
});

describe("appearance", () => {
  it("is saved for oneself only, follows to other sessions, and isn't audited or versioned", async () => {
    const user = await createUser();
    const other = await createUser();
    const actor = await actorFor(user);
    expect(await getMyAppearance(getDatabase(), actor)).toBe("system");
    const before = await loadUser(user.id);

    await setMyAppearance(getDatabase(), actor, "dark");
    expect(await getMyAppearance(getDatabase(), actor)).toBe("dark");
    expect(await getMyAppearance(getDatabase(), await actorFor(user))).toBe("dark");
    expect((await getMyAccount(getDatabase(), actor)).appearance).toBe("dark");
    expect(await getMyAppearance(getDatabase(), await actorFor(other))).toBe("system");
    expect((await loadUser(user.id)).version).toBe(before.version);
    expect(await auditOf(user.id)).toEqual([]);

    // An admin's edit made with the version read earlier still goes through.
    await updateUser(getDatabase(), admin, {
      userId: user.id,
      expectedVersion: before.version,
      name: "Renamed Person",
      email: user.email,
      emailEnabled: false,
    });
    expect(await getMyAppearance(getDatabase(), actor)).toBe("dark");
  });

  it("refuses values other than the three choices", async () => {
    const actor = await actorFor(await createUser());
    await expect(
      setMyAppearance(getDatabase(), actor, "sepia" as Appearance),
    ).rejects.toMatchObject({ code: "validation_failed" });
    expect(await getMyAppearance(getDatabase(), actor)).toBe("system");
  });
});

describe("administration", () => {
  it("deactivates at once, and reactivates without the admin role", async () => {
    const user = await createUser({ admin: true });
    const session = await startSession(user);
    const { link } = await reset(user.id);
    await deactivateUser(getDatabase(), admin, user.id);
    expect(await resolveSession(getDatabase(), session)).toBeUndefined();
    await expect(complete("reset", tokenOf(link))).rejects.toThrow();

    await reactivateUser(getDatabase(), admin, user.id);
    const listed = (await listUsers(getDatabase(), admin)).find(({ id }) => id === user.id);
    expect(listed).toMatchObject({ status: "active", isAdmin: false });
  });

  it("anonymizes only deactivated users, removing personal details", async () => {
    const user = await createUser({ name: "Very Findable" });
    await enableTwoStep(user);
    await expect(anonymizeUser(getDatabase(), admin, user.id)).rejects.toMatchObject({
      code: "conflict",
    });
    await deactivateUser(getDatabase(), admin, user.id);
    await anonymizeUser(getDatabase(), admin, user.id);
    expect(await loadUser(user.id)).toMatchObject({
      name: "Former user",
      email: null,
      passwordHash: null,
      status: "anonymized",
    });
    await expect(reactivateUser(getDatabase(), admin, user.id)).rejects.toThrow();
    const audit = await getDatabase().execute(
      sql`select * from audit_events where target_id = ${user.id}`,
    );
    expect(JSON.stringify(audit)).not.toMatch(/Findable|@example/);
  });

  it("never loses the last active admin", async () => {
    for (const command of [removeAdmin, deactivateUser]) {
      await expect(command(getDatabase(), admin, adminUser.id)).rejects.toMatchObject({
        code: "conflict",
      });
    }
    // An admin who isn't active doesn't count.
    await getDatabase().insert(organizationRoleAssignments).values({
      organizationId: adminUser.organizationId,
      userId: (await createUser({ status: "invited" })).id,
      role: "admin",
    });
    await expect(removeAdmin(getDatabase(), admin, adminUser.id)).rejects.toThrow();
  });

  it.each([
    ["removing", removeAdmin],
    ["deactivating", deactivateUser],
  ])("leaves one when two admins are %s each other at once", async (_name, command) => {
    const otherUser = await createUser({ admin: true });
    const other = await actorFor(otherUser);
    const results = await Promise.allSettled([
      command(getDatabase(), admin, otherUser.id),
      command(getDatabase(), other, adminUser.id),
    ]);
    expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
    expect(await getDatabase().select().from(organizationRoleAssignments)).toHaveLength(1);
  });

  it("adds an admin once, and only an active user", async () => {
    const user = await createUser();
    await addAdmin(getDatabase(), admin, user.id);
    await expect(addAdmin(getDatabase(), admin, user.id)).rejects.toThrow();
    const invited = await createUser({ status: "invited" });
    await expect(addAdmin(getDatabase(), admin, invited.id)).rejects.toThrow();
  });

  it("edits with a version check, and tells the user about a new address", async () => {
    const user = await createUser();
    const input = {
      userId: user.id,
      expectedVersion: 1,
      name: "Renamed",
      email: `${randomUUID()}@example.com`,
      emailEnabled: false,
    };
    await updateUser(getDatabase(), admin, input);
    await expect(updateUser(getDatabase(), admin, input)).rejects.toMatchObject({
      code: "conflict",
    });
    await expect(
      updateUser(getDatabase(), admin, { ...input, expectedVersion: 2, email: adminUser.email }),
    ).rejects.toMatchObject({ code: "conflict" });
    expect(await auditOf(user.id)).toEqual(
      expect.arrayContaining(["users.name-changed", "users.email-changed"]),
    );
    expect(await noticesOf(user.id)).toEqual(["email_changed"]);
  });

  it("unlocks, and removes two-step with notice and sign-out", async () => {
    const user = await createUser();
    await enableTwoStep(user);
    for (let i = 0; i < 5; i += 1) {
      await signIn(getDatabase(), {
        email: user.email,
        password: "wrong password here",
        requestId: randomUUID(),
      });
    }
    await unlockUser(getDatabase(), admin, user.id);
    expect((await loadUser(user.id)).lockedUntil).toBeNull();

    const session = await startSession(user);
    const remove = () =>
      removeUserTwoStep(getDatabase(), admin, { userId: user.id, emailEnabled: false });
    await remove();
    expect(await resolveSession(getDatabase(), session)).toBeUndefined();
    expect(await noticesOf(user.id)).toEqual(["two_step_removed"]);
    await expect(remove()).rejects.toMatchObject({ code: "conflict" });
  });

  it("requires two-step only once the admin has it, and applies it to live sessions", async () => {
    const user = await createUser();
    const actor = await actorFor(user);
    const save = async () =>
      updateSettings(getDatabase(), admin, {
        name: "Renamed organization",
        requireTwoStep: true,
        expectedVersion: (await getSettings(getDatabase(), admin)).version,
      });
    await expect(save()).rejects.toMatchObject({ code: "conflict" });
    await enableTwoStep(adminUser);
    await save();

    expect((await getMyAccount(getDatabase(), actor)).mustSetUpTwoStep).toBe(true);
    await expect(
      changeMyPassword(getDatabase(), actor, {
        currentPassword: PASSWORD,
        newPassword: NEW_PASSWORD,
      }),
    ).rejects.toMatchObject({ code: "forbidden" });
    const { secret } = await startTwoStep(getDatabase(), actor, PASSWORD);
    await confirmTwoStep(getDatabase(), actor, currentCode(secret));
    expect((await getMyAccount(getDatabase(), actor)).mustSetUpTwoStep).toBe(false);
  });

  it("rolls back when a later step fails", async () => {
    const { userId } = await invite();
    const before = await auditOf(userId);
    await expect(
      renewInvitation(getDatabase(), admin, { userId, delivery: "email", emailEnabled: false }),
    ).rejects.toThrow();
    expect(await auditOf(userId)).toEqual(before);
  });
});

describe("commands", () => {
  it("creates the first admin, again until accepted, then refuses", async () => {
    await clearAdmins();
    const input = { email: `${randomUUID()}@example.com`, name: "First Admin" };
    const first = await createFirstAdmin(getDatabase(), input);
    const second = await createFirstAdmin(getDatabase(), input);
    await expect(complete("invitation", tokenOf(first))).rejects.toThrow();
    await complete("invitation", tokenOf(second));
    await expect(createFirstAdmin(getDatabase(), input)).rejects.toMatchObject({
      code: "conflict",
    });
  });

  it("recovers only an active admin, optionally without two-step", async () => {
    const user = await createUser();
    const recover = (email: string, removeTwoStep = false) =>
      recoverAdmin(getDatabase(), { email, removeTwoStep, emailEnabled: false });
    await expect(recover(user.email)).rejects.toMatchObject({ code: "not_found" });

    await enableTwoStep(adminUser);
    await recover(adminUser.email);
    expect((await getMyAccount(getDatabase(), admin)).hasTwoStep).toBe(true);
    const link = await recover(adminUser.email, true);
    expect(await auditOf(adminUser.id)).toContain("auth.two-step-removed");
    await complete("reset", tokenOf(link));
  });
});
