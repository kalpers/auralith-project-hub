import { randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { getDatabase } from "@/db";
import { sbuMemberships, users, userSessions } from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import * as groupsModule from "@/modules/groups/groups";
import * as peopleModule from "@/modules/organization/people";
import type { Actor } from "@/modules/permissions/authorize";
import * as projectsModule from "@/modules/projects/projects";
import * as sbusModule from "@/modules/sbus/sbus";

import { actorFor, createUser, enableTwoStep, setRequireTwoStep } from "../../helpers/accounts";
import { createGroupRow, createProjectRow, createSbuRow, grantRole } from "../../helpers/projects";

/**
 * Phase 4's permission matrix: every SBU, group, project and people operation, for every kind of
 * actor (Phase 4 Tests). "allowed" means authorization passed; the arguments are chosen so an
 * allowed call changes nothing or fails afterwards with a conflict.
 */
const who = [
  "anonymous",
  "invited",
  "deactivated",
  "ended session",
  "admin who must set up two-step",
  "user",
  "organization admin",
  "owning SBU admin",
  "other SBU admin",
  "owning SBU member",
  "shared SBU member",
  "group grantee",
  "direct viewer",
  "direct administrator",
] as const;
type Who = (typeof who)[number];
type Result = "allowed" | "unauthenticated" | "forbidden" | "not_found";

const db = () => getDatabase();
const actors = {} as Record<Who, Actor | null>;
let sbuId: string;
let otherSbuId: string;
let sbuGroupId: string;
let projectId: string;
let projectKey: string;
let memberUser: { id: string; email: string };
let sbuAdminUser: { id: string };

const SIGNED_IN: Who[] = [
  "user",
  "organization admin",
  "owning SBU admin",
  "other SBU admin",
  "owning SBU member",
  "shared SBU member",
  "group grantee",
  "direct viewer",
  "direct administrator",
];
const BROWSERS: Who[] = [
  "owning SBU admin",
  "owning SBU member",
  "shared SBU member",
  "group grantee",
  "direct viewer",
  "direct administrator",
];
const ADMINISTRATORS: Who[] = ["owning SBU admin", "direct administrator"];

/** How a refusal looks for each kind of operation: SBU names are visible, groups and projects hide. */
type Rule = { allowed: Who[]; refusal: "forbidden" | "not_found"; browsers?: "forbidden" };
const everyone: Rule = { allowed: SIGNED_IN, refusal: "forbidden" };
const sbuManagers: Rule = {
  allowed: ["organization admin", "owning SBU admin"],
  refusal: "forbidden",
};
const sbuAdmins: Rule = { allowed: ["owning SBU admin"], refusal: "forbidden" };
const groupManagers: Rule = { allowed: ["owning SBU admin"], refusal: "not_found" };
const browse: Rule = { allowed: BROWSERS, refusal: "not_found" };
const administer: Rule = { allowed: ADMINISTRATORS, refusal: "not_found", browsers: "forbidden" };

const operations: Record<string, { rule: Rule; run: (actor: Actor | null) => Promise<unknown> }> = {
  listSbus: { rule: everyone, run: (actor) => sbusModule.listSbus(db(), actor) },
  getSbu: { rule: everyone, run: (actor) => sbusModule.getSbu(db(), actor, sbuId) },
  createSbu: {
    rule: { allowed: ["organization admin"], refusal: "forbidden" },
    // The name is taken, so an allowed call ends in a conflict.
    run: async (actor) =>
      sbusModule.createSbu(db(), actor, (await sbusModule.getSbu(db(), actors.user, sbuId)).name),
  },
  renameSbu: {
    rule: sbuManagers,
    run: (actor) => sbusModule.renameSbu(db(), actor, { sbuId, name: "X", expectedVersion: 0 }),
  },
  listSbuMembers: { rule: sbuManagers, run: (actor) => sbusModule.listSbuMembers(db(), actor, sbuId) },
  addSbuMember: {
    rule: sbuManagers,
    run: (actor) =>
      sbusModule.addSbuMember(db(), actor, {
        sbuId,
        email: memberUser.email,
        name: "Already here",
        delivery: "shown",
        emailEnabled: false,
      }),
  },
  renewSbuInvitation: {
    rule: sbuManagers,
    run: (actor) =>
      sbusModule.renewSbuInvitation(db(), actor, {
        sbuId,
        userId: memberUser.id,
        delivery: "shown",
        emailEnabled: false,
      }),
  },
  setSbuRole: {
    rule: sbuManagers,
    run: (actor) =>
      sbusModule.setSbuRole(db(), actor, {
        sbuId,
        userId: memberUser.id,
        role: "member",
        emailEnabled: false,
      }),
  },
  removeSbuMember: {
    rule: sbuManagers,
    run: async (actor) => {
      const leaver = await createUser();
      await db()
        .insert(sbuMemberships)
        .values({ organizationId: leaver.organizationId, sbuId, userId: leaver.id });
      return sbusModule.removeSbuMember(db(), actor, { sbuId, userId: leaver.id });
    },
  },
  reviewSbuAccess: {
    rule: sbuAdmins,
    run: (actor) => sbusModule.reviewSbuAccess(db(), actor, { sbuId, userId: memberUser.id }),
  },
  listOrganizationGroups: {
    rule: { allowed: ["organization admin"], refusal: "forbidden" },
    run: (actor) => groupsModule.listOrganizationGroups(db(), actor),
  },
  listSbuGroups: { rule: sbuAdmins, run: (actor) => groupsModule.listSbuGroups(db(), actor, sbuId) },
  getGroup: { rule: groupManagers, run: (actor) => groupsModule.getGroup(db(), actor, sbuGroupId) },
  createGroup: {
    rule: sbuAdmins,
    run: async (actor) =>
      groupsModule.createGroup(db(), actor, {
        sbuId,
        name: (await groupsModule.getGroup(db(), actors["owning SBU admin"], sbuGroupId)).name,
      }),
  },
  renameGroup: {
    rule: groupManagers,
    run: (actor) =>
      groupsModule.renameGroup(db(), actor, { groupId: sbuGroupId, name: "X", expectedVersion: 0 }),
  },
  deleteGroup: {
    rule: groupManagers,
    run: async (actor) => groupsModule.deleteGroup(db(), actor, (await createGroupRow(sbuId)).id),
  },
  addGroupMember: {
    rule: groupManagers,
    // Already in the group, so an allowed call ends in a conflict.
    run: (actor) =>
      groupsModule.addGroupMember(db(), actor, {
        groupId: sbuGroupId,
        userId: memberUser.id,
        emailEnabled: false,
      }),
  },
  removeGroupMember: {
    rule: groupManagers,
    run: async (actor) =>
      groupsModule.removeGroupMember(db(), actor, {
        groupId: (await createGroupRow(sbuId, [memberUser])).id,
        userId: memberUser.id,
      }),
  },
  listProjects: { rule: everyone, run: (actor) => projectsModule.listProjects(db(), actor) },
  getProject: { rule: browse, run: (actor) => projectsModule.getProject(db(), actor, projectKey) },
  createProject: {
    rule: sbuAdmins,
    // The key is taken, so an allowed call makes nothing.
    run: (actor) =>
      projectsModule.createProject(db(), actor, {
        sbuId,
        key: projectKey,
        name: `Matrix ${randomUUID()}`,
        description: "",
        leadUserId: sbuAdminUser.id,
        color: "teal",
        template: "basic",
      }),
  },
  updateProject: {
    rule: administer,
    run: async (actor) =>
      projectsModule.updateProject(db(), actor, {
        projectId,
        name: (await projectsModule.getProject(db(), actors["owning SBU admin"], projectKey)).name,
        description: "",
        leadUserId: sbuAdminUser.id,
        color: "teal",
        expectedVersion: 0,
      }),
  },
  listLeadCandidates: {
    rule: administer,
    run: (actor) => projectsModule.listLeadCandidates(db(), actor, projectId),
  },
  getProjectAccess: {
    rule: administer,
    run: (actor) => projectsModule.getProjectAccess(db(), actor, projectId),
  },
  setProjectRole: {
    rule: administer,
    run: (actor) =>
      projectsModule.setProjectRole(db(), actor, {
        projectId,
        principal: { type: "sbu", id: sbuId },
        role: "member",
        expectedVersion: 0,
      }),
  },
  setRolePermissions: {
    rule: administer,
    run: (actor) =>
      projectsModule.setRolePermissions(db(), actor, {
        projectId,
        role: "viewer",
        permissions: [],
        expectedVersion: 0,
      }),
  },
  searchPeople: {
    rule: {
      allowed: ["organization admin", "owning SBU admin", "other SBU admin", "direct administrator"],
      refusal: "forbidden",
    },
    run: (actor) => peopleModule.searchPeople(db(), actor, "te"),
  },
};

function expected(person: Who, rule: Rule): Result {
  if (["anonymous", "invited", "deactivated", "ended session"].includes(person)) {
    return "unauthenticated";
  }
  if (person === "admin who must set up two-step") return "forbidden";
  if (rule.allowed.includes(person)) return "allowed";
  if (rule.browsers && BROWSERS.includes(person)) return rule.browsers;
  return rule.refusal;
}

async function outcome(run: () => Promise<unknown>): Promise<Result> {
  try {
    await run();
    return "allowed";
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    if (["unauthenticated", "forbidden", "not_found"].includes(error.code)) {
      return error.code as Result;
    }
    return "allowed";
  }
}

beforeAll(async () => {
  const withStatus = async (status: "invited" | "deactivated") => {
    const user = await createUser();
    const actor = await actorFor(user);
    await db().update(users).set({ status }).where(eq(users.id, user.id));
    return actor;
  };
  const signedIn = async (options: Parameters<typeof createUser>[0] = {}) => {
    const user = await createUser(options);
    await enableTwoStep(user);
    return { user, actor: await actorFor(user) };
  };

  const plain = await signedIn();
  const organizationAdmin = await signedIn({ admin: true });
  const owningAdmin = await signedIn();
  const otherAdmin = await signedIn();
  const owningMember = await signedIn();
  const sharedMember = await signedIn();
  const grantee = await signedIn();
  const viewer = await signedIn();
  const directAdmin = await signedIn();

  const owning = await createSbuRow([owningMember.user], [owningAdmin.user]);
  // The project is shared with this SBU; the other SBU's admin runs a third one.
  const other = await createSbuRow([sharedMember.user]);
  await createSbuRow([], [otherAdmin.user]);
  sbuId = owning.id;
  otherSbuId = other.id;
  memberUser = owningMember.user;
  sbuAdminUser = owningAdmin.user;
  sbuGroupId = (await createGroupRow(owning.id, [owningMember.user])).id;
  const orgGroup = await createGroupRow(null, [grantee.user]);

  const project = await createProjectRow(owning.id, owningAdmin.user);
  projectId = project.id;
  projectKey = project.key;
  await grantRole(projectId, { type: "sbu", id: sbuId }, "member");
  await grantRole(projectId, { type: "sbu", id: otherSbuId }, "viewer");
  await grantRole(projectId, { type: "group", id: orgGroup.id }, "member");
  await grantRole(projectId, { type: "user", id: viewer.user.id }, "viewer");
  await grantRole(projectId, { type: "user", id: directAdmin.user.id }, "administrator");

  const ended = await actorFor(plain.user);
  await db()
    .update(userSessions)
    .set({ endedAt: new Date() })
    .where(eq(userSessions.id, ended.sessionId));

  actors.anonymous = null;
  actors.invited = await withStatus("invited");
  actors.deactivated = await withStatus("deactivated");
  actors["ended session"] = ended;
  actors["admin who must set up two-step"] = await actorFor(await createUser({ admin: true }));
  actors.user = plain.actor;
  actors["organization admin"] = organizationAdmin.actor;
  actors["owning SBU admin"] = owningAdmin.actor;
  actors["other SBU admin"] = otherAdmin.actor;
  actors["owning SBU member"] = owningMember.actor;
  actors["shared SBU member"] = sharedMember.actor;
  actors["group grantee"] = grantee.actor;
  actors["direct viewer"] = viewer.actor;
  actors["direct administrator"] = directAdmin.actor;
  await setRequireTwoStep(true);
});
afterAll(() => setRequireTwoStep(false));

// Helpers for other commands inside a transaction, never called with a request's actor, and
// `projectHasBacklog` and `projectHasTimeline`, which answer false instead of refusing and are
// checked on their own below.
const notProtected = ["removeSbuAdminRoles", "projectHasBacklog", "projectHasTimeline"];

it("covers every exported operation", () => {
  const exported = [sbusModule, groupsModule, projectsModule, peopleModule].flatMap((module) =>
    Object.entries(module)
      .filter(([, value]) => typeof value === "function")
      .map(([name]) => name),
  );
  expect([...Object.keys(operations)].sort()).toEqual(
    exported.filter((name) => !notProtected.includes(name)).sort(),
  );
});

describe("the sidebar's backlog link (Phase 8 D19)", () => {
  it.each(who)("is shown to %s only when they can browse the Scrum project", async (person) => {
    expect(await projectsModule.projectHasBacklog(db(), actors[person], projectKey)).toBe(
      BROWSERS.includes(person) && expected(person, browse) === "allowed",
    );
    expect(await projectsModule.projectHasBacklog(db(), actors[person], "NOSUCHKEY")).toBe(false);
  });
});

describe("the sidebar's timeline link (Phase 9 D13)", () => {
  it.each(who)("is shown to %s only when they can browse the project, which uses Epic", async (person) => {
    expect(await projectsModule.projectHasTimeline(db(), actors[person], projectKey)).toBe(
      BROWSERS.includes(person) && expected(person, browse) === "allowed",
    );
    expect(await projectsModule.projectHasTimeline(db(), actors[person], "NOSUCHKEY")).toBe(false);
  });
});

describe.each(who)("%s", (person) => {
  it.each(Object.keys(operations))("%s", async (name) => {
    const { rule, run } = operations[name];
    expect(await outcome(() => run(actors[person]))).toBe(expected(person, rule));
  });
});

describe("a hidden project and a missing one give the same response", () => {
  const hiders: Who[] = ["user", "organization admin", "other SBU admin"];
  const missingId = randomUUID();
  const byId: Record<string, (actor: Actor | null, id: string) => Promise<unknown>> = {
    listLeadCandidates: (actor, id) => projectsModule.listLeadCandidates(db(), actor, id),
    getProjectAccess: (actor, id) => projectsModule.getProjectAccess(db(), actor, id),
    setProjectRole: (actor, id) =>
      projectsModule.setProjectRole(db(), actor, {
        projectId: id,
        principal: { type: "sbu", id: sbuId },
        role: "member",
        expectedVersion: 0,
      }),
    setRolePermissions: (actor, id) =>
      projectsModule.setRolePermissions(db(), actor, {
        projectId: id,
        role: "viewer",
        permissions: [],
        expectedVersion: 0,
      }),
    updateProject: (actor, id) =>
      projectsModule.updateProject(db(), actor, {
        projectId: id,
        name: "X",
        description: "",
        leadUserId: sbuAdminUser.id,
        color: "teal",
        expectedVersion: 0,
      }),
  };

  const error = async (run: () => Promise<unknown>) => {
    try {
      await run();
    } catch (caught) {
      return caught instanceof AppError ? { code: caught.code, message: caught.message } : caught;
    }
    return "no error";
  };

  it.each(hiders.flatMap((person) => Object.keys(byId).map((name) => [person, name] as const)))(
    "%s: %s",
    async (person, name) => {
      const hidden = await error(() => byId[name](actors[person], projectId));
      expect(hidden).toEqual({ code: "not_found", message: "Not found or no access." });
      expect(await error(() => byId[name](actors[person], missingId))).toEqual(hidden);
    },
  );

  it.each(hiders)("%s: getProject by key", async (person) => {
    const hidden = await error(() => projectsModule.getProject(db(), actors[person], projectKey));
    expect(await error(() => projectsModule.getProject(db(), actors[person], "ZZZZZZZZZZ"))).toEqual(
      hidden,
    );
  });

  it.each(hiders)("%s: a hidden SBU group", async (person) => {
    const hidden = await error(() => groupsModule.getGroup(db(), actors[person], sbuGroupId));
    expect(await error(() => groupsModule.getGroup(db(), actors[person], missingId))).toEqual(hidden);
  });
});
