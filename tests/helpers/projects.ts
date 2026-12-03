import { randomBytes, randomUUID } from "node:crypto";

import { and, eq, inArray } from "drizzle-orm";

import { getDatabase } from "../../src/db";
import {
  groupMemberships,
  groups,
  itemTypes,
  priorities,
  projectItemTypes,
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
import { TEMPLATE_TYPES, type BuiltInType } from "../../src/modules/work-items/item-rules";
import { applyStarterBoard } from "../../src/modules/boards/boards";
import { applyStarterWorkflow } from "../../src/modules/workflows/workflows";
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

/**
 * With the default role permissions and its template's item types, but no grants, unlike a project
 * made by the command.
 */
export async function createProjectRow(
  sbuId: string,
  lead: UserRef,
  template: "scrum" | "kanban" | "basic" = "scrum",
) {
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
      template,
    })
    .returning();
  const defaults = ADJUSTABLE_ROLES.flatMap((role) =>
    ROLE_DEFAULTS[role].map((permission) => ({ projectId: project.id, role, permission })),
  );
  await getDatabase().insert(projectRolePermissions).values(defaults);
  const types = await getDatabase()
    .select({ id: itemTypes.id })
    .from(itemTypes)
    .where(
      and(
        eq(itemTypes.organizationId, organizationId),
        inArray(itemTypes.builtIn, [...TEMPLATE_TYPES[template]]),
      ),
    );
  await getDatabase()
    .insert(projectItemTypes)
    .values(types.map((type) => ({ projectId: project.id, itemTypeId: type.id })));
  await getDatabase().transaction(async (tx) => {
    await applyStarterWorkflow(tx, project);
    await applyStarterBoard(tx, project);
  });
  return project;
}

/** The ID of a built-in item type, and of a priority by name. */
export async function builtInTypeId(builtIn: BuiltInType): Promise<string> {
  const organizationId = await getTestOrganizationId();
  const [type] = await getDatabase()
    .select({ id: itemTypes.id })
    .from(itemTypes)
    .where(and(eq(itemTypes.organizationId, organizationId), eq(itemTypes.builtIn, builtIn)));
  return type.id;
}

export async function priorityId(name = "Medium"): Promise<string> {
  const organizationId = await getTestOrganizationId();
  const [priority] = await getDatabase()
    .select({ id: priorities.id })
    .from(priorities)
    .where(and(eq(priorities.organizationId, organizationId), eq(priorities.name, name)));
  return priority.id;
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
