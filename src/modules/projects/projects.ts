import { and, asc, eq, isNull, ne, or, sql, type SQL } from "drizzle-orm";

import type { Database } from "@/db";
import {
  boards,
  groups,
  itemTypes,
  projectItemTypes,
  projectRoleGrants,
  projectRolePermissions,
  projects,
  sbuMemberships,
  sbus,
  users,
} from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import { updateVersioned } from "@/infrastructure/transactions/update-versioned";
import { withTransaction, type Transaction } from "@/infrastructure/transactions/with-transaction";
import { writeAuditEvent } from "@/modules/auditing/write-audit-event";
import { requireUser, type Actor } from "@/modules/permissions/authorize";
import {
  holdsOnProject,
  projectFilter,
  requireProjectPermission,
} from "@/modules/permissions/project-access";
import {
  ADJUSTABLE_ROLES,
  mayAdjust,
  mayHoldRole,
  PROJECT_PERMISSIONS,
  ROLE_DEFAULTS,
  type AdjustableRole,
  type EstimateUnit,
  type ProjectColor,
  type ProjectPrincipal,
  type ProjectRole,
  type ProjectTemplate,
  type StoredPermission,
} from "@/modules/permissions/project-permissions";
import { getSbuPermissions, requireSbuPermission } from "@/modules/permissions/sbu-access";
import { recordView } from "@/modules/home/recent-views";
import { lockProjectKeys, projectKeyIsFree } from "./project-lifecycle";
import { applyStarterBoard } from "@/modules/boards/boards";
import { applyTemplateTypes } from "@/modules/work-items/item-types";
import { applyStarterWorkflow } from "@/modules/workflows/workflows";

type ProjectRow = typeof projects.$inferSelect;

/** Who, what and where for an audit row about a project. IDs only. */
function about(actor: Actor, project: ProjectRow) {
  return {
    organizationId: project.organizationId,
    actor: { type: "user" as const, userId: actor.userId },
    target: { type: "project", id: project.id },
    sbuId: project.sbuId,
    requestId: actor.requestId,
  };
}

const summary = {
  id: projects.id,
  key: projects.key,
  name: projects.name,
  color: projects.color,
  sbuId: projects.sbuId,
  sbuName: sbus.name,
  leadName: users.name,
};

/** Every project the actor can browse, optionally in one SBU (D21). */
export async function listProjects(
  database: Database,
  actor: Actor | null,
  options: { sbuId?: string; includeArchived?: boolean } = {},
) {
  return withTransaction(database, async (tx) => {
    const user = await requireUser(tx, actor);
    return tx
      .select(summary)
      .from(projects)
      .innerJoin(sbus, eq(sbus.id, projects.sbuId))
      .innerJoin(users, eq(users.id, projects.leadUserId))
      .where(
        and(
          projectFilter(user.id, "project.browse"),
          options.sbuId ? eq(projects.sbuId, options.sbuId) : undefined,
          // Archived projects are hidden from pickers and lists unless asked for (1.6, Phase 18 D3).
          options.includeArchived ? undefined : isNull(projects.archivedAt),
        ),
      )
      .orderBy(asc(sql`lower(${sbus.name})`), asc(sql`lower(${projects.name})`), asc(projects.id));
  });
}

/** A project by key, for anyone who can browse it. Missing and hidden are both not found. */
export async function getProject(database: Database, actor: Actor | null, key: string) {
  const found = await readProject(database, actor, key);
  // Remembered for Home after the read, never inside it (Phase 17 C1).
  await recordView(database, actor, "project", found.id);
  return found;
}

async function readProject(database: Database, actor: Actor | null, key: string) {
  return withTransaction(database, async (tx) => {
    const { user, project, permissions } = await requireProjectPermission(
      tx,
      actor,
      { key },
      "project.browse",
    );
    const [row] = await tx
      .select({
        ...summary,
        description: projects.description,
        template: projects.template,
        estimateUnit: projects.estimateUnit,
        leadUserId: projects.leadUserId,
        version: projects.version,
        archivedAt: projects.archivedAt,
      })
      .from(projects)
      .innerJoin(sbus, eq(sbus.id, projects.sbuId))
      .innerJoin(users, eq(users.id, projects.leadUserId))
      .where(eq(projects.id, project.id));
    const administers = permissions.has("project.administer");
    const [lead] = administers
      ? await tx
          .select({ hasAccess: holdsOnProject(sql`${users.id}`, project.id, "project.browse") })
          .from(users)
          .where(eq(users.id, project.leadUserId))
      : [];
    const sbuPermissions = await getSbuPermissions(tx, user, project.sbuId);
    return {
      ...row,
      permissions: PROJECT_PERMISSIONS.filter((permission) => permissions.has(permission)),
      // Only to people who administer it (D13).
      leadHasAccess: lead ? Boolean(lead.hasAccess) : undefined,
      // Renaming could reveal another, hidden project's name in the SBU, as in the Knowledge Hub.
      mayRename: administers && sbuPermissions.has("sbu.create-project"),
    };
  });
}

/** Locks the SBU, so creating and renaming in one SBU take turns, then checks the name is free. */
async function assertNameFree(
  tx: Transaction,
  sbuId: string,
  name: string,
  exceptId?: string,
): Promise<void> {
  await tx.select({ id: sbus.id }).from(sbus).where(eq(sbus.id, sbuId)).for("no key update");
  const [taken] = await tx
    .select({ id: projects.id })
    .from(projects)
    .where(
      and(
        eq(projects.sbuId, sbuId),
        sql`lower(${projects.name}) = lower(${name})`,
        exceptId ? ne(projects.id, exceptId) : undefined,
      ),
    );
  if (taken) throw new AppError("conflict");
}

export type CreateProjectInput = {
  sbuId: string;
  key: string;
  name: string;
  description: string;
  leadUserId: string;
  color: ProjectColor;
  template: ProjectTemplate;
  /** Points unless chosen (5.5, Phase 8 D15). */
  estimateUnit?: EstimateUnit;
};

export type CreateProjectResult = { outcome: "created"; key: string } | { outcome: "key-taken" };

/**
 * Only SBU admins create projects in their SBU (1.1). The SBU's members start as Members (12.4,
 * D20), and its admins always administer it (C4). The lead must belong to the SBU, so they can
 * browse it (D13).
 */
export async function createProject(
  database: Database,
  actor: Actor | null,
  input: CreateProjectInput,
): Promise<CreateProjectResult> {
  return withTransaction(database, async (tx) => {
    const { sbu } = await requireSbuPermission(tx, actor, input.sbuId, "sbu.create-project", {
      lock: true,
    });
    const [lead] = await tx
      .select({ id: users.id })
      .from(users)
      .innerJoin(sbuMemberships, eq(sbuMemberships.userId, users.id))
      .where(
        and(
          eq(users.id, input.leadUserId),
          eq(users.status, "active"),
          eq(sbuMemberships.sbuId, sbu.id),
        ),
      )
      .for("share", { of: users });
    if (!lead) throw new AppError("validation_failed");
    await assertNameFree(tx, sbu.id, input.name);
    // Takes turns with key changes, and refuses a key kept as an old one (Phase 18 D7, C1).
    await lockProjectKeys(tx, sbu.organizationId);
    if (!(await projectKeyIsFree(tx, sbu.organizationId, input.key))) return { outcome: "key-taken" };

    const [project] = await tx
      .insert(projects)
      .values({
        organizationId: sbu.organizationId,
        sbuId: sbu.id,
        key: input.key,
        name: input.name,
        description: input.description,
        leadUserId: lead.id,
        color: input.color,
        template: input.template,
        estimateUnit: input.estimateUnit ?? "points",
      })
      .onConflictDoNothing({ target: [projects.organizationId, projects.key] })
      .returning();
    if (!project) return { outcome: "key-taken" };

    await tx.insert(projectRoleGrants).values({
      organizationId: sbu.organizationId,
      projectId: project.id,
      role: "member",
      sbuId: sbu.id,
    });
    const defaults = ADJUSTABLE_ROLES.flatMap((role) =>
      ROLE_DEFAULTS[role].map((permission) => ({ projectId: project.id, role, permission })),
    );
    if (defaults.length > 0) await tx.insert(projectRolePermissions).values(defaults);
    await applyTemplateTypes(tx, project);
    await applyStarterWorkflow(tx, project);
    await applyStarterBoard(tx, project);
    await writeAuditEvent(tx, {
      ...about(actor!, project),
      event: "projects.created",
      details: { template: project.template },
    });
    return { outcome: "created", key: project.key };
  });
}

/** Details, for people who administer the project (D14). The template and key stay (1.3, 1.7). */
export async function updateProject(
  database: Database,
  actor: Actor | null,
  input: {
    projectId: string;
    name: string;
    description: string;
    leadUserId: string;
    color: ProjectColor;
    /** Left as it is when not given. Changing it converts no estimates (Phase 8 D15). */
    estimateUnit?: EstimateUnit;
    expectedVersion: number;
  },
): Promise<void> {
  await withTransaction(database, async (tx) => {
    const { user, project } = await requireProjectPermission(
      tx,
      actor,
      { id: input.projectId },
      "project.administer",
      { lock: true },
    );
    if (input.name !== project.name) {
      const sbuPermissions = await getSbuPermissions(tx, user, project.sbuId);
      if (!sbuPermissions.has("sbu.create-project")) throw new AppError("forbidden");
      await assertNameFree(tx, project.sbuId, input.name, project.id);
    }
    if (input.leadUserId !== project.leadUserId) {
      const [lead] = await tx
        .select({ id: users.id })
        .from(users)
        .where(
          and(
            eq(users.id, input.leadUserId),
            holdsOnProject(sql`${users.id}`, project.id, "project.browse"),
          ),
        )
        .for("share");
      if (!lead) throw new AppError("validation_failed");
    }
    await updateVersioned(
      tx,
      projects,
      { id: project.id, expectedVersion: input.expectedVersion },
      {
        name: input.name,
        description: input.description,
        leadUserId: input.leadUserId,
        color: input.color,
        estimateUnit: input.estimateUnit ?? project.estimateUnit,
      },
    );
    await writeAuditEvent(tx, { ...about(actor!, project), event: "projects.updated", details: {} });
  });
}

/** People who can browse the project, for choosing a lead (D13). */
export async function listLeadCandidates(
  database: Database,
  actor: Actor | null,
  projectId: string,
) {
  return withTransaction(database, async (tx) => {
    const { project } = await requireProjectPermission(
      tx,
      actor,
      { id: projectId },
      "project.administer",
    );
    return tx
      .select({ id: users.id, name: users.name, email: users.email })
      .from(users)
      .where(
        and(
          eq(users.organizationId, project.organizationId),
          holdsOnProject(sql`users.id`, project.id, "project.browse"),
        ),
      )
      .orderBy(asc(sql`lower(${users.name})`), asc(users.id));
  });
}

export type AccessEntry = { principal: ProjectPrincipal; name: string; role: ProjectRole };

/** Who holds which role, and what each role allows. For people who administer the project (D22). */
export async function getProjectAccess(
  database: Database,
  actor: Actor | null,
  projectId: string,
) {
  return withTransaction(database, async (tx) => {
    const { project } = await requireProjectPermission(
      tx,
      actor,
      { id: projectId },
      "project.administer",
    );
    const rows = await tx
      .select({
        userId: projectRoleGrants.userId,
        groupId: projectRoleGrants.groupId,
        sbuId: projectRoleGrants.sbuId,
        name: sql<string>`coalesce(${users.name}, ${groups.name}, ${sbus.name})`,
        role: projectRoleGrants.role,
      })
      .from(projectRoleGrants)
      .leftJoin(users, eq(users.id, projectRoleGrants.userId))
      .leftJoin(groups, eq(groups.id, projectRoleGrants.groupId))
      .leftJoin(sbus, eq(sbus.id, projectRoleGrants.sbuId))
      .where(eq(projectRoleGrants.projectId, project.id));
    const entries: AccessEntry[] = rows
      .map((row) => ({
        principal: (row.userId
          ? { type: "user", id: row.userId }
          : row.groupId
            ? { type: "group", id: row.groupId }
            : { type: "sbu", id: row.sbuId! }) satisfies ProjectPrincipal,
        name: row.name,
        role: row.role,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));

    const stored = await tx
      .select({ role: projectRolePermissions.role, permission: projectRolePermissions.permission })
      .from(projectRolePermissions)
      .where(eq(projectRolePermissions.projectId, project.id));
    const roles = Object.fromEntries(
      ADJUSTABLE_ROLES.map((role) => [
        role,
        stored
          .filter((row) => row.role === role)
          .map((row) => row.permission as StoredPermission),
      ]),
    ) as Record<AdjustableRole, StoredPermission[]>;

    // D19: organization groups and the owning SBU's groups, never another SBU's.
    const availableGroups = await tx
      .select({ id: groups.id, name: groups.name, sbuId: groups.sbuId })
      .from(groups)
      .where(
        and(
          eq(groups.organizationId, project.organizationId),
          or(isNull(groups.sbuId), eq(groups.sbuId, project.sbuId)),
        ),
      )
      .orderBy(asc(sql`lower(${groups.name})`));
    const availableSbus = await tx
      .select({ id: sbus.id, name: sbus.name })
      .from(sbus)
      .where(eq(sbus.organizationId, project.organizationId))
      .orderBy(asc(sql`lower(${sbus.name})`));

    return { version: project.version, entries, roles, availableGroups, availableSbus };
  });
}

function principalWhere(principal: ProjectPrincipal): SQL {
  switch (principal.type) {
    case "user":
      return eq(projectRoleGrants.userId, principal.id);
    case "group":
      return eq(projectRoleGrants.groupId, principal.id);
    case "sbu":
      return eq(projectRoleGrants.sbuId, principal.id);
  }
}

/** Checks the principal exists and may be given a role (D19). A wrong one is not found. */
async function assertPrincipal(
  tx: Transaction,
  project: ProjectRow,
  principal: ProjectPrincipal,
): Promise<void> {
  let found = false;
  if (principal.type === "user") {
    const [user] = await tx
      .select({ status: users.status, organizationId: users.organizationId })
      .from(users)
      .where(eq(users.id, principal.id))
      .for("share");
    found = user?.status === "active" && user.organizationId === project.organizationId;
  } else if (principal.type === "group") {
    // Waits for a deletion in progress.
    const [group] = await tx
      .select({ sbuId: groups.sbuId, organizationId: groups.organizationId })
      .from(groups)
      .where(eq(groups.id, principal.id))
      .for("share");
    found =
      group?.organizationId === project.organizationId &&
      (group.sbuId === null || group.sbuId === project.sbuId);
  } else {
    const [sbu] = await tx
      .select({ organizationId: sbus.organizationId })
      .from(sbus)
      .where(eq(sbus.id, principal.id));
    found = sbu?.organizationId === project.organizationId;
  }
  if (!found) throw new AppError("not_found");
}

/** Gives a principal a role, changes it, or with no role removes it (12.3, 1.4, D19). */
export async function setProjectRole(
  database: Database,
  actor: Actor | null,
  input: {
    projectId: string;
    principal: ProjectPrincipal;
    role: ProjectRole | null;
    expectedVersion: number;
  },
): Promise<void> {
  await withTransaction(database, async (tx) => {
    const { project } = await requireProjectPermission(
      tx,
      actor,
      { id: input.projectId },
      "project.administer",
      { lock: true },
    );
    const { principal, role } = input;
    if (role && !mayHoldRole(project, principal, role)) throw new AppError("validation_failed");
    if (role) await assertPrincipal(tx, project, principal);

    const [before] = await tx
      .delete(projectRoleGrants)
      .where(and(eq(projectRoleGrants.projectId, project.id), principalWhere(principal)))
      .returning({ role: projectRoleGrants.role });
    if (!before && !role) throw new AppError("not_found");
    if (role) {
      await tx.insert(projectRoleGrants).values({
        organizationId: project.organizationId,
        projectId: project.id,
        role,
        userId: principal.type === "user" ? principal.id : null,
        groupId: principal.type === "group" ? principal.id : null,
        sbuId: principal.type === "sbu" ? principal.id : null,
      });
    }
    await updateVersioned(
      tx,
      projects,
      { id: project.id, expectedVersion: input.expectedVersion },
      {},
    );
    await writeAuditEvent(tx, {
      ...about(actor!, project),
      event: "projects.access-changed",
      details: {
        principalType: principal.type,
        principalId: principal.id,
        before: before?.role ?? null,
        after: role,
      },
    });
  });
}

/** Replaces what Viewer or Member holds on a project, besides browse (D18). */
export async function setRolePermissions(
  database: Database,
  actor: Actor | null,
  input: {
    projectId: string;
    role: AdjustableRole;
    permissions: StoredPermission[];
    expectedVersion: number;
  },
): Promise<void> {
  await withTransaction(database, async (tx) => {
    const { project } = await requireProjectPermission(
      tx,
      actor,
      { id: input.projectId },
      "project.administer",
      { lock: true },
    );
    const after = [...new Set(input.permissions)];
    if (!mayAdjust(input.role, after)) throw new AppError("validation_failed");

    const removedRows = await tx
      .delete(projectRolePermissions)
      .where(
        and(
          eq(projectRolePermissions.projectId, project.id),
          eq(projectRolePermissions.role, input.role),
        ),
      )
      .returning({ permission: projectRolePermissions.permission });
    if (after.length > 0) {
      await tx
        .insert(projectRolePermissions)
        .values(after.map((permission) => ({ projectId: project.id, role: input.role, permission })));
    }
    const before = new Set(removedRows.map((row) => row.permission as StoredPermission));
    const order = (list: StoredPermission[]) =>
      list.sort((a, b) => PROJECT_PERMISSIONS.indexOf(a) - PROJECT_PERMISSIONS.indexOf(b));
    await updateVersioned(
      tx,
      projects,
      { id: project.id, expectedVersion: input.expectedVersion },
      {},
    );
    await writeAuditEvent(tx, {
      ...about(actor!, project),
      event: "projects.role-changed",
      details: {
        role: input.role,
        added: order(after.filter((permission) => !before.has(permission))),
        removed: order([...before].filter((permission) => !after.includes(permission))),
      },
    });
  });
}

/**
 * Whether a project has a backlog to link to (5.1, 5.6, Phase 8 D19): every Scrum project, and a
 * Kanban project whose board uses one. False for anyone who can't browse it, as for a missing one.
 */
/**
 * Whether a project's sidebar links to a timeline (Phase 9 D13): it uses an epic-level type. False,
 * not a refusal, when it can't be browsed, as for the backlog.
 */
export async function projectHasTimeline(database: Database, actor: Actor | null, key: string): Promise<boolean> {
  return withTransaction(database, async (tx) => {
    try {
      const { project } = await requireProjectPermission(tx, actor, { key }, "project.browse");
      const [epicType] = await tx
        .select({ id: itemTypes.id })
        .from(projectItemTypes)
        .innerJoin(itemTypes, eq(itemTypes.id, projectItemTypes.itemTypeId))
        .where(and(eq(projectItemTypes.projectId, project.id), eq(itemTypes.level, "epic")))
        .limit(1);
      return Boolean(epicType);
    } catch (error) {
      if (error instanceof AppError) return false;
      throw error;
    }
  });
}

export async function projectHasBacklog(database: Database, actor: Actor | null, key: string): Promise<boolean> {
  return withTransaction(database, async (tx) => {
    try {
      const { project } = await requireProjectPermission(tx, actor, { key }, "project.browse");
      if (project.template === "scrum") return true;
      const [board] = await tx
        .select({ backlogEnabled: boards.backlogEnabled })
        .from(boards)
        .where(eq(boards.projectId, project.id));
      return board?.backlogEnabled ?? false;
    } catch (error) {
      if (error instanceof AppError) return false;
      throw error;
    }
  });
}
