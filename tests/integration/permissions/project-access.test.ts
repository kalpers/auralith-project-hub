import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { getDatabase } from "@/db";
import { projectRolePermissions, projects, sbuMemberships, users } from "@/db/schema";
import { withTransaction } from "@/infrastructure/transactions/with-transaction";
import { getProjectPermissions, projectFilter } from "@/modules/permissions/project-access";
import {
  PROJECT_PERMISSIONS,
  type ProjectPermission,
  type ProjectPrincipal,
  type ProjectRole,
} from "@/modules/permissions/project-permissions";

import { createUser } from "../../helpers/accounts";
import { createGroupRow, createProjectRow, createSbuRow, grantRole } from "../../helpers/projects";

const db = () => getDatabase();
const check = (userId: string, projectId: string) =>
  withTransaction(db(), (tx) => getProjectPermissions(tx, userId, projectId));

/** The list filter's answer for one project and permission, to compare with the single check. */
async function listed(userId: string, projectId: string): Promise<Set<ProjectPermission>> {
  const result = new Set<ProjectPermission>();
  for (const permission of PROJECT_PERMISSIONS) {
    const rows = await db()
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.id, projectId), projectFilter(userId, permission)));
    if (rows.length > 0) result.add(permission);
  }
  return result;
}

// Written apart from the engine's own tables, so a mistake in one shows (D17).
const MEMBER: ProjectPermission[] = [
  "project.browse",
  "items.create",
  "items.edit",
  "items.transition",
  "items.assign",
  "items.be-assigned",
  "items.comment",
  "items.attach",
  "items.log-work",
];
const EXPECTED: Record<ProjectRole, ProjectPermission[]> = {
  viewer: ["project.browse"],
  member: MEMBER,
  administrator: [...PROJECT_PERMISSIONS],
};

let person: Awaited<ReturnType<typeof createUser>>;
let lead: typeof person;
let owning: Awaited<ReturnType<typeof createSbuRow>>;
let other: typeof owning;
let principals: Record<string, ProjectPrincipal>;

beforeAll(async () => {
  person = await createUser();
  lead = await createUser();
  owning = await createSbuRow([person, lead]);
  other = await createSbuRow([person]);
  principals = {
    person: { type: "user", id: person.id },
    "owning SBU": { type: "sbu", id: owning.id },
    "other SBU": { type: "sbu", id: other.id },
    "organization group": { type: "group", id: (await createGroupRow(null, [person])).id },
    "SBU group": { type: "group", id: (await createGroupRow(owning.id, [person])).id },
  };
});

const cases = Object.entries({
  person: ["viewer", "member", "administrator"],
  "owning SBU": ["viewer", "member", "administrator"],
  "other SBU": ["viewer", "member"],
  "organization group": ["viewer", "member", "administrator"],
  "SBU group": ["viewer", "member", "administrator"],
} as Record<string, ProjectRole[]>).flatMap(([name, roles]) =>
  roles.map((role) => [name, role] as const),
);

describe("one grant", () => {
  it.each(cases)("%s as %s", async (name, role) => {
    const project = await createProjectRow(owning.id, lead);
    expect(await check(person.id, project.id)).toEqual(new Set());
    await grantRole(project.id, principals[name], role);
    const single = await check(person.id, project.id);
    expect(single).toEqual(new Set(EXPECTED[role]));
    expect(await listed(person.id, project.id)).toEqual(single);
  });
});

describe("rules", () => {
  it("gives the owning SBU's admins every permission without a grant, and other SBUs' admins none (C4)", async () => {
    const admin = await createUser();
    const otherAdmin = await createUser();
    const sbu = await createSbuRow([], [admin]);
    await createSbuRow([], [otherAdmin]);
    const project = await createProjectRow(sbu.id, admin);
    expect(await check(admin.id, project.id)).toEqual(new Set(PROJECT_PERMISSIONS));
    expect(await listed(admin.id, project.id)).toEqual(new Set(PROJECT_PERMISSIONS));
    expect(await check(otherAdmin.id, project.id)).toEqual(new Set());
  });

  it("gives an organization admin nothing without a grant (D15)", async () => {
    const admin = await createUser({ admin: true });
    const project = await createProjectRow(owning.id, lead);
    await grantRole(project.id, principals["owning SBU"], "member");
    expect(await check(admin.id, project.id)).toEqual(new Set());
  });

  it("joins overlapping grants: grants only add", async () => {
    const project = await createProjectRow(owning.id, lead);
    await grantRole(project.id, principals["owning SBU"], "viewer");
    await grantRole(project.id, principals["organization group"], "member");
    expect(await check(person.id, project.id)).toEqual(new Set(MEMBER));
    await grantRole(project.id, principals.person, "administrator");
    expect(await check(person.id, project.id)).toEqual(new Set(PROJECT_PERMISSIONS));
  });

  it("follows the project's adjusted role permissions at once (D18)", async () => {
    const project = await createProjectRow(owning.id, lead);
    await grantRole(project.id, principals.person, "member");
    await db()
      .delete(projectRolePermissions)
      .where(
        and(eq(projectRolePermissions.projectId, project.id), eq(projectRolePermissions.role, "member")),
      );
    await db()
      .insert(projectRolePermissions)
      .values({ projectId: project.id, role: "member", permission: "items.delete" });
    expect(await check(person.id, project.id)).toEqual(new Set(["project.browse", "items.delete"]));
  });

  it("gives nothing to someone who isn't active", async () => {
    for (const status of ["invited", "deactivated"] as const) {
      const someone = await createUser({ status });
      const project = await createProjectRow(owning.id, lead);
      await grantRole(project.id, { type: "user", id: someone.id }, "administrator");
      expect(await check(someone.id, project.id)).toEqual(new Set());
    }
  });

  it("ends SBU-group access when the person leaves the SBU (12.8)", async () => {
    const leaver = await createUser();
    const sbu = await createSbuRow([leaver]);
    const group = await createGroupRow(sbu.id, [leaver]);
    const project = await createProjectRow(sbu.id, lead);
    await grantRole(project.id, { type: "group", id: group.id }, "member");
    expect(await check(leaver.id, project.id)).toEqual(new Set(MEMBER));
    await db()
      .delete(sbuMemberships)
      .where(and(eq(sbuMemberships.sbuId, sbu.id), eq(sbuMemberships.userId, leaver.id)));
    expect(await check(leaver.id, project.id)).toEqual(new Set());
  });

  it("stops at once when an account is deactivated", async () => {
    const someone = await createUser();
    const project = await createProjectRow(owning.id, lead);
    await grantRole(project.id, { type: "user", id: someone.id }, "member");
    expect(await check(someone.id, project.id)).toEqual(new Set(MEMBER));
    await db().update(users).set({ status: "deactivated" }).where(eq(users.id, someone.id));
    expect(await check(someone.id, project.id)).toEqual(new Set());
  });
});
