import { randomUUID } from "node:crypto";

import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";

import { getDatabase } from "@/db";
import {
  accountNotices,
  auditEvents,
  groupMemberships,
  organizationRoleAssignments,
  outboxEvents,
  projectRoleGrants,
  projectRolePermissions,
  projects,
  sbuMemberships,
} from "@/db/schema";
import { withTransaction } from "@/infrastructure/transactions/with-transaction";
import { completeLink } from "@/modules/auth/account-links";
import {
  addGroupMember,
  createGroup,
  deleteGroup,
  getGroup,
  renameGroup,
} from "@/modules/groups/groups";
import { searchPeople } from "@/modules/organization/people";
import {
  anonymizeUser,
  deactivateUser,
  getUser,
  inviteUser,
  reactivateUser,
} from "@/modules/organization/users";
import type { Actor } from "@/modules/permissions/authorize";
import { getProjectPermissions } from "@/modules/permissions/project-access";
import {
  PROJECT_PERMISSIONS,
  type AdjustableRole,
  type ProjectPrincipal,
  type ProjectRole,
  type StoredPermission,
} from "@/modules/permissions/project-permissions";
import {
  createProject,
  getProject,
  getProjectAccess,
  listLeadCandidates,
  listProjects,
  setProjectRole,
  setRolePermissions,
  updateProject,
} from "@/modules/projects/projects";
import {
  addSbuMember,
  createSbu,
  listSbuMembers,
  removeSbuMember,
  renameSbu,
  renewSbuInvitation,
  reviewSbuAccess,
  setSbuRole,
} from "@/modules/sbus/sbus";

import { actorFor, auditOf, createUser } from "../../helpers/accounts";
import {
  createGroupRow,
  createProjectRow,
  createSbuRow,
  grantRole,
  uniqueKey,
} from "../../helpers/projects";

const db = () => getDatabase();
const newEmail = () => `${randomUUID()}@example.com`;
const conflict = { code: "conflict" };
const notFound = { code: "not_found" };
const forbidden = { code: "forbidden" };
const invalid = { code: "validation_failed" };

let organizationAdmin: Actor;
let adminUser: Awaited<ReturnType<typeof createUser>>;
let admin: Actor;
let sbu: Awaited<ReturnType<typeof createSbuRow>>;

beforeEach(async () => {
  organizationAdmin = await actorFor(await createUser({ admin: true }));
  adminUser = await createUser();
  admin = await actorFor(adminUser);
  sbu = await createSbuRow([], [adminUser]);
});

const add = (actor: Actor, sbuId: string, email: string, delivery: "shown" | "email" = "shown") =>
  addSbuMember(db(), actor, { sbuId, email, name: "New Person", delivery, emailEnabled: false });
const accept = (link: string | undefined) =>
  completeLink(db(), {
    purpose: "invitation",
    token: link!.split("#")[1],
    password: "another good passphrase",
    emailEnabled: false,
    requestId: randomUUID(),
  });
const noticesOf = async (userId: string) =>
  (await db().select().from(accountNotices).where(eq(accountNotices.userId, userId))).map(
    ({ kind }) => kind,
  );
const permissionsOf = (userId: string, projectId: string) =>
  withTransaction(db(), (tx) => getProjectPermissions(tx, userId, projectId));
const versionOf = async (projectId: string) =>
  (await db().select().from(projects).where(eq(projects.id, projectId)))[0].version;

async function newProject(
  overrides: Partial<Parameters<typeof createProject>[2]> = {},
  actor: Actor = admin,
) {
  const result = await createProject(db(), actor, {
    sbuId: sbu.id,
    key: uniqueKey(),
    name: `Project ${randomUUID()}`,
    description: "",
    leadUserId: adminUser.id,
    color: "teal",
    template: "scrum",
    ...overrides,
  });
  if (result.outcome !== "created") throw new Error(result.outcome);
  const [row] = await db().select().from(projects).where(eq(projects.key, result.key));
  return row;
}
const setRole = async (
  actor: Actor,
  projectId: string,
  principal: ProjectPrincipal,
  role: ProjectRole | null,
) =>
  setProjectRole(db(), actor, {
    projectId,
    principal,
    role,
    expectedVersion: await versionOf(projectId),
  });
const setRolePerms = async (
  actor: Actor,
  projectId: string,
  role: AdjustableRole,
  permissions: StoredPermission[],
) =>
  setRolePermissions(db(), actor, {
    projectId,
    role,
    permissions,
    expectedVersion: await versionOf(projectId),
  });
async function addMember(user: { email: string }, sbuId = sbu.id, actor = admin) {
  await add(actor, sbuId, user.email);
}

describe("SBUs", () => {
  it("are created by organization admins with unique names, and renamed with a version check", async () => {
    const name = `Name ${randomUUID()}`;
    await expect(createSbu(db(), admin, name)).rejects.toMatchObject(forbidden);
    const id = await createSbu(db(), organizationAdmin, name);
    await expect(createSbu(db(), organizationAdmin, name.toUpperCase())).rejects.toMatchObject(
      conflict,
    );
    const rename = (value: string) =>
      renameSbu(db(), organizationAdmin, { sbuId: id, name: value, expectedVersion: 1 });
    await expect(rename(sbu.name)).rejects.toMatchObject(conflict);
    await rename(`${name} 2`);
    await expect(rename(`${name} 3`)).rejects.toMatchObject(conflict);
    expect(await auditOf(id)).toEqual(["sbus.created", "sbus.renamed"]);
    const rows = await db().select().from(auditEvents).where(eq(auditEvents.targetId, id));
    expect(rows.every((row) => row.sbuId === id)).toBe(true);
  });

  it("gives an invited person nothing until they accept, then the SBU's projects", async () => {
    const project = await newProject();
    const { outcome, link } = await add(admin, sbu.id, newEmail());
    expect(outcome).toBe("invited");
    const member = (await listSbuMembers(db(), admin, sbu.id)).find(
      ({ status }) => status === "invited",
    )!;
    expect(await permissionsOf(member.userId, project.id)).toEqual(new Set());
    await accept(link);
    expect((await permissionsOf(member.userId, project.id)).has("items.edit")).toBe(true);
  });

  it("adds an active person at once, and refuses repeats and people who left", async () => {
    const user = await createUser();
    expect(await add(admin, sbu.id, user.email)).toEqual({ outcome: "added" });
    await expect(add(admin, sbu.id, user.email)).rejects.toMatchObject(conflict);
    const gone = await createUser({ status: "deactivated" });
    await expect(add(admin, sbu.id, gone.email)).rejects.toMatchObject(conflict);
  });

  it("rolls back an invitation whose delivery is refused", async () => {
    const email = newEmail();
    await expect(add(admin, sbu.id, email, "email")).rejects.toMatchObject(conflict);
    expect((await add(admin, sbu.id, email)).outcome).toBe("invited");
  });

  it("protects its last active admin from SBU admins, not from organization admins (D5)", async () => {
    const demote = (actor: Actor) =>
      setSbuRole(db(), actor, {
        sbuId: sbu.id,
        userId: adminUser.id,
        role: "member",
        emailEnabled: false,
      });
    await expect(demote(admin)).rejects.toMatchObject(conflict);
    await expect(
      removeSbuMember(db(), admin, { sbuId: sbu.id, userId: adminUser.id }),
    ).rejects.toMatchObject(conflict);
    await demote(organizationAdmin);
  });

  it("keeps one admin when two remove each other at once", async () => {
    const otherUser = await createUser();
    await addMember(otherUser);
    await setSbuRole(db(), admin, {
      sbuId: sbu.id,
      userId: otherUser.id,
      role: "admin",
      emailEnabled: false,
    });
    const other = await actorFor(otherUser);
    const results = await Promise.allSettled([
      removeSbuMember(db(), admin, { sbuId: sbu.id, userId: otherUser.id }),
      removeSbuMember(db(), other, { sbuId: sbu.id, userId: adminUser.id }),
    ]);
    expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
  });

  it("show members only to their admins and organization admins (D1)", async () => {
    const member = await createUser();
    await addMember(member);
    await expect(listSbuMembers(db(), await actorFor(member), sbu.id)).rejects.toMatchObject(
      forbidden,
    );
    expect(await listSbuMembers(db(), organizationAdmin, sbu.id)).toHaveLength(2);
  });
});

describe("taking over an invited account (D7)", () => {
  it("renews only while this SBU is the person's only access", async () => {
    await add(admin, sbu.id, newEmail());
    const member = (await listSbuMembers(db(), admin, sbu.id)).find(
      (m) => m.status === "invited",
    )!;
    const renew = () =>
      renewSbuInvitation(db(), admin, {
        sbuId: sbu.id,
        userId: member.userId,
        delivery: "shown",
        emailEnabled: false,
      });
    expect((await renew()).link).toBeDefined();

    const otherUser = await createUser();
    const otherSbu = await createSbuRow([], [otherUser]);
    await add(await actorFor(otherUser), otherSbu.id, member.email!);
    await expect(renew()).rejects.toMatchObject(conflict);
  });

  it("cancels a link already handed over when another SBU adds the person", async () => {
    const email = newEmail();
    const { link } = await add(admin, sbu.id, email);
    const otherUser = await createUser();
    const otherSbu = await createSbuRow([], [otherUser]);
    expect((await add(await actorFor(otherUser), otherSbu.id, email)).outcome).toBe("added");
    await expect(accept(link)).rejects.toMatchObject(notFound);
  });

  it.each(["group", "project role", "organization role"] as const)(
    "refuses when they have a %s",
    async (kind) => {
      const { userId } = await inviteUser(db(), organizationAdmin, {
        email: newEmail(),
        name: "Person",
        delivery: "shown",
        emailEnabled: false,
      });
      const organizationId = sbu.organizationId;
      await db().insert(sbuMemberships).values({ organizationId, sbuId: sbu.id, userId });
      if (kind === "group") await createGroupRow(null, [{ id: userId }]);
      if (kind === "project role") {
        const project = await createProjectRow(sbu.id, adminUser);
        await grantRole(project.id, { type: "user", id: userId }, "viewer");
      }
      if (kind === "organization role") {
        await db()
          .insert(organizationRoleAssignments)
          .values({ organizationId, userId, role: "admin" });
      }
      await expect(
        renewSbuInvitation(db(), admin, {
          sbuId: sbu.id,
          userId,
          delivery: "shown",
          emailEnabled: false,
        }),
      ).rejects.toMatchObject(conflict);
    },
  );
});

describe("organization admins giving themselves access (C2)", () => {
  it("is audited and tells the SBU's admins, for membership and admin", async () => {
    const self = await createUser({ admin: true });
    const actor = await actorFor(self);
    await add(actor, sbu.id, self.email);
    await setSbuRole(db(), actor, {
      sbuId: sbu.id,
      userId: self.id,
      role: "admin",
      emailEnabled: true,
    });
    expect(
      (await auditOf(sbu.id)).filter((event) => event === "sbus.access-self-granted"),
    ).toHaveLength(2);
    expect(await noticesOf(adminUser.id)).toEqual(["admin_self_granted", "admin_self_granted"]);
    const queued = await db().select().from(outboxEvents);
    expect(
      queued.some(
        ({ payload }) => payload.userId === adminUser.id && payload.kind === "admin_self_granted",
      ),
    ).toBe(true);
    expect(await noticesOf(self.id)).toEqual([]);
  });

  it("is audited for a group, and tells the admins of SBUs whose projects it opens", async () => {
    const self = await createUser({ admin: true });
    const group = await createGroupRow(null);
    const project = await createProjectRow(sbu.id, adminUser);
    await grantRole(project.id, { type: "group", id: group.id }, "member");
    await addGroupMember(db(), await actorFor(self), {
      groupId: group.id,
      userId: self.id,
      emailEnabled: false,
    });
    expect(await auditOf(group.id)).toEqual([
      "groups.member-added",
      "groups.access-self-granted",
    ]);
    expect(await noticesOf(adminUser.id)).toEqual(["admin_self_granted"]);
    expect((await permissionsOf(self.id, project.id)).has("items.edit")).toBe(true);
  });

  it("adding someone else is ordinary", async () => {
    const other = await createUser();
    await add(organizationAdmin, sbu.id, other.email);
    expect(await auditOf(sbu.id)).not.toContain("sbus.access-self-granted");
    expect(await noticesOf(adminUser.id)).toEqual([]);
  });
});

describe("groups (12.1)", () => {
  it("SBU groups take only SBU members, and organization groups only active people (D3)", async () => {
    const member = await createUser();
    const outsider = await createUser();
    await addMember(member);
    const groupId = await createGroup(db(), admin, { sbuId: sbu.id, name: "Team" });
    await addGroupMember(db(), admin, { groupId, userId: member.id, emailEnabled: false });
    await expect(
      addGroupMember(db(), admin, { groupId, userId: outsider.id, emailEnabled: false }),
    ).rejects.toMatchObject(notFound);

    const orgGroup = await createGroup(db(), organizationAdmin, { sbuId: null, name: "Org" });
    const gone = await createUser({ status: "deactivated" });
    await expect(
      addGroupMember(db(), organizationAdmin, { groupId: orgGroup, userId: gone.id, emailEnabled: false }),
    ).rejects.toMatchObject(notFound);
    // SBU admins don't manage organization groups, and organization admins don't see SBU groups.
    await expect(getGroup(db(), admin, orgGroup)).rejects.toMatchObject(notFound);
    await expect(getGroup(db(), organizationAdmin, groupId)).rejects.toMatchObject(notFound);
  });

  it("have names unique within an SBU only", async () => {
    const otherSbu = await createSbuRow([], [adminUser]);
    await createGroup(db(), admin, { sbuId: sbu.id, name: "Same" });
    await expect(createGroup(db(), admin, { sbuId: sbu.id, name: "same" })).rejects.toMatchObject(
      conflict,
    );
    const second = await createGroup(db(), admin, { sbuId: otherSbu.id, name: "Same" });
    await expect(
      renameGroup(db(), admin, { groupId: second, name: "Other", expectedVersion: 2 }),
    ).rejects.toMatchObject(conflict);
  });

  it("end access through them at once when deleted, showing a count only (D8)", async () => {
    const member = await createUser();
    await addMember(member);
    const group = await createGroupRow(sbu.id, [member]);
    const project = await createProjectRow(sbu.id, adminUser);
    await grantRole(project.id, { type: "group", id: group.id }, "administrator");
    expect((await getGroup(db(), admin, group.id)).projectCount).toBe(1);
    expect(await permissionsOf(member.id, project.id)).toEqual(new Set(PROJECT_PERMISSIONS));
    await deleteGroup(db(), admin, group.id);
    expect(await permissionsOf(member.id, project.id)).toEqual(new Set());
    expect(await auditOf(group.id)).toEqual(["groups.deleted"]);
  });

  it("leave nothing behind when given a role and deleted at once", async () => {
    const group = await createGroupRow(sbu.id);
    const project = await createProjectRow(sbu.id, adminUser);
    await Promise.allSettled([
      setRole(admin, project.id, { type: "group", id: group.id }, "member"),
      deleteGroup(db(), admin, group.id),
    ]);
    const left = await db()
      .select()
      .from(projectRoleGrants)
      .where(eq(projectRoleGrants.groupId, group.id));
    expect(left).toEqual([]);
  });
});

describe("leaving an SBU (12.8, D4)", () => {
  it("ends SBU and SBU group access and lists what remains", async () => {
    const member = await createUser();
    await addMember(member);
    const sbuGroup = await createGroupRow(sbu.id, [member]);
    const orgGroup = await createGroupRow(null, [member]);
    const viaSbu = await newProject();
    const viaGroup = await createProjectRow(sbu.id, adminUser);
    await grantRole(viaGroup.id, { type: "group", id: sbuGroup.id }, "member");
    const direct = await createProjectRow(sbu.id, adminUser);
    await grantRole(direct.id, { type: "user", id: member.id }, "viewer");
    const viaOrgGroup = await createProjectRow(sbu.id, adminUser);
    await grantRole(viaOrgGroup.id, { type: "group", id: orgGroup.id }, "member");

    await removeSbuMember(db(), admin, { sbuId: sbu.id, userId: member.id });
    expect(await permissionsOf(member.id, viaSbu.id)).toEqual(new Set());
    expect(await permissionsOf(member.id, viaGroup.id)).toEqual(new Set());
    const memberships = await db()
      .select()
      .from(groupMemberships)
      .where(eq(groupMemberships.groupId, sbuGroup.id));
    expect(memberships).toEqual([]);

    const review = await reviewSbuAccess(db(), admin, { sbuId: sbu.id, userId: member.id });
    expect(review.isMember).toBe(false);
    expect(review.grants.map(({ projectId, through, role }) => ({ projectId, through, role }))).toEqual(
      expect.arrayContaining([
        { projectId: direct.id, through: "direct", role: "viewer" },
        { projectId: viaOrgGroup.id, through: "organization group", role: "member" },
      ]),
    );
    expect(review.grants).toHaveLength(2);
  });

  it("doesn't show someone with no connection to the SBU", async () => {
    const stranger = await createUser();
    await expect(
      reviewSbuAccess(db(), admin, { sbuId: sbu.id, userId: stranger.id }),
    ).rejects.toMatchObject(notFound);
  });

  it("never leaves a group membership behind when joining at the same time", async () => {
    for (let round = 0; round < 5; round += 1) {
      const member = await createUser();
      await addMember(member);
      const group = await createGroupRow(sbu.id);
      await Promise.allSettled([
        addGroupMember(db(), admin, { groupId: group.id, userId: member.id, emailEnabled: false }),
        removeSbuMember(db(), admin, { sbuId: sbu.id, userId: member.id }),
      ]);
      const left = await db()
        .select()
        .from(groupMemberships)
        .where(and(eq(groupMemberships.groupId, group.id), eq(groupMemberships.userId, member.id)));
      expect(left).toEqual([]);
    }
  });
});

describe("projects (1.1, 1.2, D10 to D15, D20)", () => {
  it("are created by SBU admins only, with the SBU as Member and default roles", async () => {
    const member = await createUser();
    await addMember(member);
    await expect(newProject({}, organizationAdmin)).rejects.toMatchObject(forbidden);
    await expect(newProject({}, await actorFor(member))).rejects.toMatchObject(forbidden);

    const project = await newProject({ template: "kanban", color: "plum" });
    expect(project).toMatchObject({ template: "kanban", color: "plum", leadUserId: adminUser.id });
    const grants = await db()
      .select()
      .from(projectRoleGrants)
      .where(eq(projectRoleGrants.projectId, project.id));
    expect(grants).toMatchObject([{ sbuId: sbu.id, role: "member", userId: null, groupId: null }]);
    const stored = await db()
      .select()
      .from(projectRolePermissions)
      .where(eq(projectRolePermissions.projectId, project.id));
    expect(stored.filter((row) => row.role === "viewer")).toEqual([]);
    expect(stored.filter((row) => row.role === "member")).toHaveLength(8);

    expect((await permissionsOf(member.id, project.id)).has("items.delete")).toBe(false);
    expect(await permissionsOf(adminUser.id, project.id)).toEqual(new Set(PROJECT_PERMISSIONS));

    const [row] = await db().select().from(auditEvents).where(eq(auditEvents.targetId, project.id));
    expect(row).toMatchObject({
      event: "projects.created",
      sbuId: sbu.id,
      details: { template: "kanban" },
    });
  });

  it("have keys unique across the organization (D10)", async () => {
    const key = uniqueKey();
    await newProject({ key });
    const otherAdmin = await createUser();
    const otherSbu = await createSbuRow([], [otherAdmin]);
    const result = await createProject(db(), await actorFor(otherAdmin), {
      sbuId: otherSbu.id,
      key,
      name: "Elsewhere",
      description: "",
      leadUserId: otherAdmin.id,
      color: "teal",
      template: "basic",
    });
    expect(result).toEqual({ outcome: "key-taken" });
  });

  it("have names unique within an SBU, even when created at once", async () => {
    const name = `Same ${randomUUID()}`;
    const results = await Promise.allSettled([newProject({ name }), newProject({ name })]);
    expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
    await expect(newProject({ name: name.toUpperCase() })).rejects.toMatchObject(conflict);
    const otherSbu = await createSbuRow([], [adminUser]);
    await newProject({ name, sbuId: otherSbu.id });
  });

  it("need a lead who belongs to the SBU (D13)", async () => {
    const outsider = await createUser();
    await expect(newProject({ leadUserId: outsider.id })).rejects.toMatchObject(invalid);
  });

  it("are hidden from people without access, the same as missing ones", async () => {
    const project = await newProject();
    const stranger = await actorFor(await createUser());
    for (const actor of [stranger, organizationAdmin]) {
      await expect(getProject(db(), actor, project.key)).rejects.toMatchObject(notFound);
      await expect(getProject(db(), actor, "NOSUCHKEY")).rejects.toMatchObject(notFound);
      expect((await listProjects(db(), actor)).map(({ id }) => id)).not.toContain(project.id);
    }
  });

  it("are renamed by SBU admins only, so a taken hidden name isn't revealed", async () => {
    const projectAdmin = await createUser();
    const project = await newProject();
    await grantRole(project.id, { type: "user", id: projectAdmin.id }, "administrator");
    const update = (actor: Actor, name: string) =>
      versionOf(project.id).then((expectedVersion) =>
        updateProject(db(), actor, {
          projectId: project.id,
          name,
          description: "New words",
          leadUserId: adminUser.id,
          color: "rose",
          expectedVersion,
        }),
      );
    await expect(update(await actorFor(projectAdmin), "Other name")).rejects.toMatchObject(
      forbidden,
    );
    await update(await actorFor(projectAdmin), project.name);
    await update(admin, "Renamed");
    expect((await getProject(db(), admin, project.key)).name).toBe("Renamed");
    await expect(
      updateProject(db(), admin, {
        projectId: project.id,
        name: "Renamed",
        description: "",
        leadUserId: adminUser.id,
        color: "rose",
        expectedVersion: 1,
      }),
    ).rejects.toMatchObject(conflict);
  });

  it("take a lead who can browse, and say when the lead lost access (D13)", async () => {
    const member = await createUser();
    await addMember(member);
    const outsider = await createUser();
    const project = await newProject();
    const changeLead = async (leadUserId: string) =>
      updateProject(db(), admin, {
        projectId: project.id,
        name: project.name,
        description: "",
        leadUserId,
        color: "teal",
        expectedVersion: await versionOf(project.id),
      });
    await expect(changeLead(outsider.id)).rejects.toMatchObject(invalid);
    expect((await listLeadCandidates(db(), admin, project.id)).map(({ id }) => id)).toContain(
      member.id,
    );
    await changeLead(member.id);
    expect((await getProject(db(), admin, project.key)).leadHasAccess).toBe(true);
    await removeSbuMember(db(), admin, { sbuId: sbu.id, userId: member.id });
    const after = await getProject(db(), admin, project.key);
    expect(after.leadHasAccess).toBe(false);
    expect(after.leadUserId).toBe(member.id);
  });
});

describe("roles and access (12.3, 1.4, D18, D19, D22)", () => {
  it("share with another SBU as Viewer or Member, never Administrator", async () => {
    const reader = await createUser();
    const otherSbu = await createSbuRow([reader]);
    const project = await newProject();
    const other: ProjectPrincipal = { type: "sbu", id: otherSbu.id };
    await expect(setRole(admin, project.id, other, "administrator")).rejects.toMatchObject(invalid);
    await setRole(admin, project.id, other, "viewer");
    expect(await permissionsOf(reader.id, project.id)).toEqual(new Set(["project.browse"]));
    await setRole(admin, project.id, other, "member");
    expect((await permissionsOf(reader.id, project.id)).has("items.edit")).toBe(true);
    await setRole(admin, project.id, other, null);
    expect(await permissionsOf(reader.id, project.id)).toEqual(new Set());
  });

  it("refuse another SBU's group, people who aren't active and unknown grantees", async () => {
    const otherSbu = await createSbuRow();
    const otherGroup = await createGroupRow(otherSbu.id);
    const gone = await createUser({ status: "deactivated" });
    const project = await newProject();
    for (const principal of [
      { type: "group", id: otherGroup.id },
      { type: "user", id: gone.id },
      { type: "sbu", id: randomUUID() },
    ] as ProjectPrincipal[]) {
      await expect(setRole(admin, project.id, principal, "member")).rejects.toMatchObject(notFound);
    }
    await expect(
      setRole(admin, project.id, { type: "user", id: randomUUID() }, null),
    ).rejects.toMatchObject(notFound);
  });

  it("change with a version check and are audited with IDs and roles only", async () => {
    const person = await createUser({ name: "Secret Name" });
    const project = await newProject({ description: "Secret description" });
    const principal: ProjectPrincipal = { type: "user", id: person.id };
    await setRole(admin, project.id, principal, "viewer");
    await setRole(admin, project.id, principal, "administrator");
    await expect(
      setProjectRole(db(), admin, {
        projectId: project.id,
        principal,
        role: "member",
        expectedVersion: 1,
      }),
    ).rejects.toMatchObject(conflict);
    const rows = await db()
      .select()
      .from(auditEvents)
      .where(and(eq(auditEvents.targetId, project.id), eq(auditEvents.event, "projects.access-changed")));
    expect(rows.map(({ details }) => details)).toEqual([
      { principalType: "user", principalId: person.id, before: null, after: "viewer" },
      { principalType: "user", principalId: person.id, before: "viewer", after: "administrator" },
    ]);
    const all = JSON.stringify(
      await db().select().from(auditEvents).where(eq(auditEvents.targetId, project.id)),
    );
    expect(all).not.toContain("Secret");
    expect(all).not.toContain(project.name);
  });

  it("adjust Viewer and Member within their limits, at once, audited (D18)", async () => {
    const member = await createUser();
    await addMember(member);
    const project = await newProject();
    await expect(setRolePerms(admin, project.id, "viewer", ["items.edit"])).rejects.toMatchObject(
      invalid,
    );
    await expect(
      setRolePerms(admin, project.id, "member", ["project.administer" as StoredPermission]),
    ).rejects.toMatchObject(invalid);
    await setRolePerms(admin, project.id, "member", ["items.create", "items.delete"]);
    expect(await permissionsOf(member.id, project.id)).toEqual(
      new Set(["project.browse", "items.create", "items.delete"]),
    );
    const [row] = await db()
      .select()
      .from(auditEvents)
      .where(and(eq(auditEvents.targetId, project.id), eq(auditEvents.event, "projects.role-changed")));
    expect(row.details).toEqual({
      role: "member",
      added: ["items.delete"],
      removed: [
        "items.edit",
        "items.transition",
        "items.assign",
        "items.be-assigned",
        "items.comment",
        "items.attach",
        "items.log-work",
      ],
    });
    const access = await getProjectAccess(db(), admin, project.id);
    expect(access.roles.member).toEqual(expect.arrayContaining(["items.create", "items.delete"]));
  });

  it("show the access list to people who administer the project only", async () => {
    const member = await createUser();
    await addMember(member);
    const project = await newProject();
    await expect(getProjectAccess(db(), await actorFor(member), project.id)).rejects.toMatchObject(
      forbidden,
    );
    await expect(
      getProjectAccess(db(), await actorFor(await createUser()), project.id),
    ).rejects.toMatchObject(notFound);
    const access = await getProjectAccess(db(), admin, project.id);
    expect(access.entries).toMatchObject([{ principal: { type: "sbu", id: sbu.id }, role: "member" }]);
  });

  it("let an SBU admin administer without a grant, which can't be removed (C4)", async () => {
    const project = await newProject();
    await setRole(admin, project.id, { type: "sbu", id: sbu.id }, null);
    expect(await permissionsOf(adminUser.id, project.id)).toEqual(new Set(PROJECT_PERMISSIONS));
  });
});

describe("deactivating and anonymizing (D9)", () => {
  it("removes SBU admin roles on deactivation; memberships and roles return on reactivation", async () => {
    const person = await createUser();
    await addMember(person);
    await setSbuRole(db(), admin, {
      sbuId: sbu.id,
      userId: person.id,
      role: "admin",
      emailEnabled: false,
    });
    const project = await newProject();
    const direct = await createProjectRow(sbu.id, adminUser);
    await grantRole(direct.id, { type: "user", id: person.id }, "viewer");
    await createGroupRow(null, [person]);

    await deactivateUser(db(), organizationAdmin, person.id);
    expect(await permissionsOf(person.id, project.id)).toEqual(new Set());
    const user = await getUser(db(), organizationAdmin, person.id);
    expect(user).toMatchObject({ sbuNames: [sbu.name], groupCount: 1, directGrantCount: 1 });

    await reactivateUser(db(), organizationAdmin, person.id);
    const members = await listSbuMembers(db(), admin, sbu.id);
    expect(members.find(({ userId }) => userId === person.id)?.role).toBe("member");
    expect((await permissionsOf(person.id, project.id)).has("items.edit")).toBe(true);
    expect((await permissionsOf(person.id, project.id)).has("project.administer")).toBe(false);
  });

  it("removes memberships and direct roles on anonymizing", async () => {
    const person = await createUser();
    await addMember(person);
    const direct = await createProjectRow(sbu.id, adminUser);
    await grantRole(direct.id, { type: "user", id: person.id }, "viewer");
    await createGroupRow(null, [person]);
    await deactivateUser(db(), organizationAdmin, person.id);
    await anonymizeUser(db(), organizationAdmin, person.id);
    expect(await getUser(db(), organizationAdmin, person.id)).toMatchObject({
      sbuNames: [],
      groupCount: 0,
      directGrantCount: 0,
    });
  });
});

describe("finding people (C5)", () => {
  it("is for administrators of an SBU, group or project only", async () => {
    const plain = await actorFor(await createUser());
    await expect(searchPeople(db(), plain, "test")).rejects.toMatchObject(forbidden);
    expect(Array.isArray(await searchPeople(db(), admin, "test"))).toBe(true);
    expect(Array.isArray(await searchPeople(db(), organizationAdmin, "test"))).toBe(true);
    const projectAdmin = await createUser();
    const project = await createProjectRow(sbu.id, adminUser);
    await grantRole(project.id, { type: "user", id: projectAdmin.id }, "administrator");
    expect(Array.isArray(await searchPeople(db(), await actorFor(projectAdmin), "test"))).toBe(true);
  });

  it("needs two characters, finds active people only, at most 10, and treats wildcards as text", async () => {
    const tag = randomUUID().slice(0, 8);
    for (let index = 0; index < 12; index += 1) await createUser({ name: `Find ${tag} ${index}` });
    await createUser({ name: `Find ${tag} gone`, status: "deactivated" });
    expect(await searchPeople(db(), admin, "a")).toEqual([]);
    const found = await searchPeople(db(), admin, tag);
    expect(found).toHaveLength(10);
    expect(found.every(({ name }) => !name.includes("gone"))).toBe(true);
    expect(Object.keys(found[0]).sort()).toEqual(["email", "id", "name"]);
    expect(await searchPeople(db(), admin, "%_%")).toEqual([]);
  });
});
