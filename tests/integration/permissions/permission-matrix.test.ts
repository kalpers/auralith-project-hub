import { randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { getDatabase } from "@/db";
import { users, userSessions } from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import * as account from "@/modules/auth/account";
import * as settings from "@/modules/organization/settings";
import * as globalLists from "@/modules/work-items/global-lists";
import * as organizationUsers from "@/modules/organization/users";
import type { Actor } from "@/modules/permissions/authorize";

import {
  actorFor,
  createUser,
  enableTwoStep,
  PASSWORD,
  setRequireTwoStep,
} from "../../helpers/accounts";

const who = [
  "anonymous",
  "invited",
  "deactivated",
  "ended session",
  "another user's session",
  "user",
  "admin",
  "admin who must set up two-step",
] as const;
type Who = (typeof who)[number];
type Result = "allowed" | "unauthenticated" | "forbidden";

const db = () => getDatabase();
const missing = randomUUID();

// What each operation does for someone signed in. Arguments may be invalid: "allowed" means only
// that authorization passed, so any other error is fine.
type Level = "own account" | "own account, also during setup" | "admin";
const operations: Record<string, { level: Level; run: (actor: Actor | null) => Promise<unknown> }> = {
  getMyAccount: {
    level: "own account, also during setup",
    run: (actor) => account.getMyAccount(db(), actor),
  },
  changeMyName: { level: "own account", run: (actor) => account.changeMyName(db(), actor, "Name") },
  changeMyPassword: {
    level: "own account",
    run: (actor) =>
      account.changeMyPassword(db(), actor, { currentPassword: PASSWORD, newPassword: "short" }),
  },
  startTwoStep: {
    level: "own account, also during setup",
    run: (actor) => account.startTwoStep(db(), actor, PASSWORD),
  },
  confirmTwoStep: {
    level: "own account, also during setup",
    run: (actor) => account.confirmTwoStep(db(), actor, "0"),
  },
  renewRecoveryCodes: {
    level: "own account",
    run: (actor) => account.renewRecoveryCodes(db(), actor, PASSWORD),
  },
  removeMyTwoStep: {
    level: "own account",
    run: (actor) => account.removeMyTwoStep(db(), actor, PASSWORD),
  },
  endMySession: {
    level: "own account, also during setup",
    run: (actor) => account.endMySession(db(), actor, missing),
  },
  endMyOtherSessions: {
    level: "own account, also during setup",
    run: (actor) => account.endMyOtherSessions(db(), actor),
  },
  setMyAppearance: {
    level: "own account, also during setup",
    run: (actor) => account.setMyAppearance(db(), actor, "system"),
  },
  dismissNotice: {
    level: "own account, also during setup",
    run: (actor) => account.dismissNotice(db(), actor, missing),
  },
  listUsers: { level: "admin", run: (actor) => organizationUsers.listUsers(db(), actor) },
  getUser: { level: "admin", run: (actor) => organizationUsers.getUser(db(), actor, missing) },
  inviteUser: {
    level: "admin",
    run: (actor) =>
      organizationUsers.inviteUser(db(), actor, {
        email: `${randomUUID()}@example.com`,
        name: "Person",
        delivery: "email",
        emailEnabled: false,
      }),
  },
  renewInvitation: {
    level: "admin",
    run: (actor) =>
      organizationUsers.renewInvitation(db(), actor, {
        userId: missing,
        delivery: "shown",
        emailEnabled: false,
      }),
  },
  createResetLink: {
    level: "admin",
    run: (actor) =>
      organizationUsers.createResetLink(db(), actor, {
        userId: missing,
        delivery: "shown",
        emailEnabled: false,
      }),
  },
  updateUser: {
    level: "admin",
    run: (actor) =>
      organizationUsers.updateUser(db(), actor, {
        userId: missing,
        expectedVersion: 1,
        name: "Name",
        email: "a@example.com",
        emailEnabled: false,
      }),
  },
  unlockUser: { level: "admin", run: (actor) => organizationUsers.unlockUser(db(), actor, missing) },
  removeUserTwoStep: {
    level: "admin",
    run: (actor) =>
      organizationUsers.removeUserTwoStep(db(), actor, { userId: missing, emailEnabled: false }),
  },
  deactivateUser: {
    level: "admin",
    run: (actor) => organizationUsers.deactivateUser(db(), actor, missing),
  },
  reactivateUser: {
    level: "admin",
    run: (actor) => organizationUsers.reactivateUser(db(), actor, missing),
  },
  anonymizeUser: {
    level: "admin",
    run: (actor) => organizationUsers.anonymizeUser(db(), actor, missing),
  },
  addAdmin: { level: "admin", run: (actor) => organizationUsers.addAdmin(db(), actor, missing) },
  removeAdmin: {
    level: "admin",
    run: (actor) => organizationUsers.removeAdmin(db(), actor, missing),
  },
  getSettings: { level: "admin", run: (actor) => settings.getSettings(db(), actor) },
  updateSettings: {
    level: "admin",
    run: (actor) =>
      settings.updateSettings(db(), actor, {
        name: "Name",
        requireTwoStep: false,
        expectedVersion: 0,
      }),
  },
  // Phase 13 (C2): the time zone, with the version no organization has, so nothing changes.
  "updateSettings: time zone": {
    level: "admin",
    run: (actor) =>
      settings.updateSettings(db(), actor, {
        name: "Name",
        requireTwoStep: false,
        timeZone: "Europe/Berlin",
        expectedVersion: 0,
      }),
  },
  "updateSettings: search language": {
    level: "admin",
    run: (actor) =>
      settings.updateSettings(db(), actor, {
        name: "Name",
        requireTwoStep: false,
        searchLanguage: "simple",
        expectedVersion: 0,
      }),
  },
  sendTestEmail: { level: "admin", run: (actor) => settings.sendTestEmail(db(), actor, false) },
  // The global list screens' reads (Phase 20 D1, D2), joined to the matrix in Phase 21 (D14c).
  "listPriorities: global lists": { level: "admin", run: (actor) => globalLists.listPriorities(db(), actor) },
  "listResolutionsForAdmin: global lists": {
    level: "admin",
    run: (actor) => globalLists.listResolutionsForAdmin(db(), actor),
  },
  "listLinkTypesForAdmin: global lists": {
    level: "admin",
    run: (actor) => globalLists.listLinkTypesForAdmin(db(), actor),
  },
};

// Reads that never refuse, because every screen asks: the caller's own choice or a default (Phase 3 D18).
const ownChoiceOrDefault = ["getMyAppearance"];

// Without an actor: install commands, the public reset request and a helper for settings.
const notProtected = [
  "requestReset",
  "createFirstAdmin",
  "recoverAdmin",
  "countPeopleWithoutTwoStep",
];

function expected(person: Who, level: Level): Result {
  if (person === "admin") return "allowed";
  if (person === "user") return level === "admin" ? "forbidden" : "allowed";
  if (person === "admin who must set up two-step") {
    return level === "own account, also during setup" ? "allowed" : "forbidden";
  }
  return "unauthenticated";
}

const actors = {} as Record<Who, Actor | null>;

beforeAll(async () => {
  const withStatus = async (status: "invited" | "deactivated") => {
    const user = await createUser({ admin: true });
    const actor = await actorFor(user);
    await db().update(users).set({ status }).where(eq(users.id, user.id));
    return actor;
  };
  const adminUser = await createUser({ admin: true });
  await enableTwoStep(adminUser);
  const plainUser = await createUser();
  await enableTwoStep(plainUser);

  actors.anonymous = null;
  actors.invited = await withStatus("invited");
  actors.deactivated = await withStatus("deactivated");
  actors["ended session"] = await actorFor(adminUser);
  await db()
    .update(userSessions)
    .set({ endedAt: new Date() })
    .where(eq(userSessions.id, actors["ended session"].sessionId));
  actors["another user's session"] = {
    ...(await actorFor(adminUser)),
    sessionId: (await actorFor(plainUser)).sessionId,
  };
  actors.user = await actorFor(plainUser);
  actors.admin = await actorFor(adminUser);
  actors["admin who must set up two-step"] = await actorFor(await createUser({ admin: true }));
  await setRequireTwoStep(true);
});
afterAll(() => setRequireTwoStep(false));

it("covers every exported operation", () => {
  const exported = [account, settings, organizationUsers].flatMap((module) =>
    Object.entries(module)
      .filter(([, value]) => typeof value === "function")
      .map(([name]) => name),
  );
  // A name with a space is a second case of an operation listed under its own name.
  const named = Object.keys(operations).filter((name) => !name.includes(" "));
  expect([...named, ...ownChoiceOrDefault, ...notProtected].sort()).toEqual(
    exported.sort(),
  );
});

describe("getMyAppearance", () => {
  // Every account behind the actors chooses dark, so "system" means the choice wasn't read.
  beforeAll(() => db().update(users).set({ appearance: "dark" }));
  afterAll(() => db().update(users).set({ appearance: "system" }));

  it.each(who)("%s", async (person) => {
    const signedIn = ["user", "admin", "admin who must set up two-step"].includes(person);
    expect(await account.getMyAppearance(db(), actors[person])).toBe(signedIn ? "dark" : "system");
  });
});

describe.each(who)("%s", (person) => {
  // Removing two-step would change what later operations see, so it runs last.
  const names = Object.keys(operations).sort(
    (a, b) => Number(a === "removeMyTwoStep") - Number(b === "removeMyTwoStep"),
  );
  it.each(names)("%s", async (name) => {
    const { level, run } = operations[name];
    let result: Result = "allowed";
    try {
      await run(actors[person]);
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      if (error.code === "unauthenticated" || error.code === "forbidden") result = error.code;
    }
    expect(result).toBe(expected(person, level));
  });
});
