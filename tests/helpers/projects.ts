import { randomBytes, randomUUID } from "node:crypto";

import { getDatabase } from "../../src/db";
import {
  groupMemberships,
  groups,
  projectRoleGrants,
  projectRolePermissions,
  projects,
  sbuMemberships,
  sbus,
} from "../../src/db/schema";
import {
  ADJUSTABLE_ROLES,
  ROLE_DEFAULTS,
  type ProjectPrincipal,
  type ProjectRole,
} from "../../src/modules/permissions/project-permissions";
import { getTestOrganizationId } from "./organization";

type UserRef = { id: string };

export async function createSbuRow(members: UserRef[] = [], admins: UserRef[] = []) {
  const organizationId = await getTestOrganizationId();
  const [sbu] = await getDatabase()
    .insert(sbus)
    .values({ organizationId, name: `SBU ${randomUUID()}` })
    .returning();
  for (const [list, role] of [
    [members, "member"],
    [admins, "admin"],
  ] as const) {
    for (const user of list) {
      await getDatabase()
        .insert(sbuMemberships)
        .values({ organizationId, sbuId: sbu.id, userId: user.id, role });
    }
  }
  return sbu;
}

export async function createGroupRow(sbuId: string | null, members: UserRef[] = []) {
  const organizationId = await getTestOrganizationId();
  const [group] = await getDatabase()
    .insert(groups)
    .values({ organizationId, sbuId, name: `Group ${randomUUID()}` })
    .returning();
  for (const user of members) {
    await getDatabase()
      .insert(groupMemberships)
      .values({ organizationId, groupId: group.id, userId: user.id });
  }
  return group;
}

/** Ten random letters, so tests never share a key. */
export function uniqueKey(): string {
  return [...randomBytes(10)].map((byte) => String.fromCharCode(65 + (byte % 26))).join("");
}

/** With the default role permissions and no grants, unlike a project made by the command. */
export async function createProjectRow(sbuId: string, lead: UserRef) {
  const organizationId = await getTestOrganizationId();
  const [project] = await getDatabase()
    .insert(projects)
    .values({
      organizationId,
      sbuId,
      key: uniqueKey(),
      name: `Project ${randomUUID()}`,
      leadUserId: lead.id,
      color: "teal",
      template: "scrum",
    })
    .returning();
  const defaults = ADJUSTABLE_ROLES.flatMap((role) =>
    ROLE_DEFAULTS[role].map((permission) => ({ projectId: project.id, role, permission })),
  );
  await getDatabase().insert(projectRolePermissions).values(defaults);
  return project;
}

export async function grantRole(projectId: string, principal: ProjectPrincipal, role: ProjectRole) {
  const organizationId = await getTestOrganizationId();
  await getDatabase()
    .insert(projectRoleGrants)
    .values({
      organizationId,
      projectId,
      role,
      userId: principal.type === "user" ? principal.id : null,
      groupId: principal.type === "group" ? principal.id : null,
      sbuId: principal.type === "sbu" ? principal.id : null,
    });
}
