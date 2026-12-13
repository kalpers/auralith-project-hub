import { and, asc, count, eq, inArray, isNull, or, sql } from "drizzle-orm";

import type { Database } from "@/db";
import {
  backgroundJobs,
  itemTypes,
  organizations,
  projectComponents,
  projectVersions,
  users,
  workflowStatuses,
  workItemComponents,
  workItems,
  workItemVersions,
} from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import { withTransaction, type Transaction } from "@/infrastructure/transactions/with-transaction";
import { writeAuditEvent } from "@/modules/auditing/write-audit-event";
import { announceProjectChange } from "@/modules/live-updates/live-events";
import { localDayAndHour } from "@/modules/notifications/notification-rules";
import { requireUser, type Actor } from "@/modules/permissions/authorize";
import { itemFilter } from "@/modules/permissions/item-access";
import {
  holdsOnProject,
  requireProjectPermission,
  type AuthorizedProject,
} from "@/modules/permissions/project-access";
import type { ProjectPermission } from "@/modules/permissions/project-permissions";
import { visibleInProject } from "@/modules/work-items/hierarchy";
import { formatItemKey } from "@/modules/work-items/item-rules";
import { typeOrder } from "@/modules/work-items/item-types";
import type { StatusCategory } from "@/modules/workflows/workflow-rules";

import {
  compareNames,
  compareVersions,
  groupReleaseNotes,
  isOverdue,
  MAX_COMPONENTS,
  MAX_VERSIONS,
  normalizeReleaseDescription,
  normalizeReleaseName,
  stepTarget,
  validVersionDates,
  VERSION_ITEMS_PAGE,
  versionProgress,
} from "./release-rules";

/**
 * A project's components and versions (1.5, area 13, Phase 15). Components are managed with
 * `project.administer` (D2), versions with `releases.manage` (D8); both are seen by anyone who can
 * browse the project. Counts, lists and notes show only items the reader can view (C5).
 */

export const VERSION_MOVE_JOB = "versions.move-unfinished";

export type ReleaseRefusal = "name-taken" | "limit" | "in-use" | "busy" | "state";

/** A change the rules don't allow (D5, D8, C2, C3). Only for people who can see the project. */
export class ReleaseRefusedError extends AppError {
  constructor(readonly reason: ReleaseRefusal) {
    super("conflict");
    this.name = "ReleaseRefusedError";
  }
}

/** Whether an error is a second component or version of the same name at the same moment. */
function isNameTaken(error: unknown): boolean {
  let cause = error;
  for (let depth = 0; depth < 5 && cause instanceof Error; depth += 1) {
    const { code, constraint_name } = cause as { code?: unknown; constraint_name?: unknown };
    if (
      code === "23505" &&
      (constraint_name === "project_versions_name_unique" || constraint_name === "project_components_name_unique")
    ) {
      return true;
    }
    cause = cause.cause;
  }
  return false;
}

/** Runs a command, turning a name clash at the same moment into its refusal. */
async function naming<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (isNameTaken(error)) throw new ReleaseRefusedError("name-taken");
    throw error;
  }
}

async function organizationToday(tx: Transaction, organizationId: string): Promise<string> {
  const [org] = await tx
    .select({ timeZone: organizations.timeZone })
    .from(organizations)
    .where(eq(organizations.id, organizationId));
  return localDayAndHour(new Date(), org.timeZone).day;
}

// ---------------------------------------------------------------------------------------------
// Versions (13.1 to 13.5)

export type VersionRow = typeof projectVersions.$inferSelect;

/**
 * A version and its project, for someone with `permission` there. Missing, deleted and hidden
 * versions are all not found. With `lock`, the version row is locked for the change.
 */
export async function requireVersion(
  tx: Transaction,
  actor: Actor | null,
  versionId: string,
  permission: ProjectPermission,
  options: { lock?: boolean } = {},
): Promise<AuthorizedProject & { version: VersionRow }> {
  const user = await requireUser(tx, actor);
  const [found] = await tx
    .select({ projectId: projectVersions.projectId, organizationId: projectVersions.organizationId })
    .from(projectVersions)
    .where(eq(projectVersions.id, versionId));
  if (!found || found.organizationId !== user.organizationId) throw new AppError("not_found");
  const authorized = await requireProjectPermission(tx, actor, { id: found.projectId }, permission);
  const query = tx.select().from(projectVersions).where(eq(projectVersions.id, versionId)).$dynamic();
  const [version] = options.lock ? await query.for("update") : await query;
  if (!version || version.deletedAt !== null) throw new AppError("not_found");
  return { ...authorized, version };
}

/** The release move still running for a version, as the one released or the one items go to (C2). */
export async function runningMove(tx: Transaction, versionId: string) {
  const [job] = await tx
    .select({
      id: backgroundJobs.id,
      versionId: sql<string>`${backgroundJobs.input} ->> 'versionId'`,
      targetVersionId: sql<string>`${backgroundJobs.input} ->> 'targetVersionId'`,
    })
    .from(backgroundJobs)
    .where(
      and(
        eq(backgroundJobs.kind, VERSION_MOVE_JOB),
        inArray(backgroundJobs.status, ["queued", "running"]),
        or(
          sql`${backgroundJobs.input} ->> 'versionId' = ${versionId}`,
          sql`${backgroundJobs.input} ->> 'targetVersionId' = ${versionId}`,
        ),
      ),
    )
    .limit(1);
  return job ?? null;
}

export type VersionDetails = {
  name: string;
  description: string;
  startDate: string | null;
  releaseDate: string | null;
};

function checkVersionDetails(details: VersionDetails) {
  const name = normalizeReleaseName(details.name);
  const description = normalizeReleaseDescription(details.description);
  if (!name || description === null || !validVersionDates(details.startDate, details.releaseDate)) {
    throw new AppError("validation_failed");
  }
  return { name, description, startDate: details.startDate, releaseDate: details.releaseDate };
}

/** Creates an unreleased version (13.1, D6, D8), with `releases.manage`. */
export async function createVersion(
  database: Database,
  actor: Actor | null,
  input: { projectId: string; details: VersionDetails },
): Promise<{ versionId: string }> {
  return naming(() =>
    withTransaction(database, async (tx) => {
      // The project row lock makes two creations take turns, for the limit.
      const { project } = await requireProjectPermission(tx, actor, { id: input.projectId }, "releases.manage", {
        lock: true,
      });
      const details = checkVersionDetails(input.details);
      const [{ total }] = await tx
        .select({ total: count() })
        .from(projectVersions)
        .where(and(eq(projectVersions.projectId, project.id), isNull(projectVersions.deletedAt)));
      if (total >= MAX_VERSIONS) throw new ReleaseRefusedError("limit");
      const [version] = await tx
        .insert(projectVersions)
        .values({ organizationId: project.organizationId, projectId: project.id, ...details })
        .returning({ id: projectVersions.id });
      await announceProjectChange(tx, { projectId: project.id, change: "versions" });
      return { versionId: version.id };
    }),
  );
}

/** Renames, describes or re-dates a version in any state (D8). */
export async function updateVersion(
  database: Database,
  actor: Actor | null,
  input: { versionId: string; expectedVersion: number; details: VersionDetails },
): Promise<void> {
  await naming(() =>
    withTransaction(database, async (tx) => {
      const { project, version } = await requireVersion(tx, actor, input.versionId, "releases.manage", { lock: true });
      if (version.version !== input.expectedVersion) throw new AppError("conflict");
      const details = checkVersionDetails(input.details);
      await tx
        .update(projectVersions)
        .set({ ...details, version: sql`${projectVersions.version} + 1` })
        .where(eq(projectVersions.id, version.id));
      await announceProjectChange(tx, { projectId: project.id, change: "versions" });
    }),
  );
}

const STEP_EVENTS = {
  unrelease: "versions.unreleased",
  archive: "versions.archived",
  unarchive: "versions.unarchived",
} as const;

/**
 * Unreleases, archives or unarchives a version (D9, C3, 13.5). Releasing has its own command with
 * its unfinished items (`release-version.ts`). A version items are still moving into can't be
 * archived until the move ends (C2).
 */
export async function changeVersionState(
  database: Database,
  actor: Actor | null,
  input: { versionId: string; expectedVersion: number; step: keyof typeof STEP_EVENTS },
): Promise<void> {
  await withTransaction(database, async (tx) => {
    const { user, project, version } = await requireVersion(tx, actor, input.versionId, "releases.manage", {
      lock: true,
    });
    if (version.version !== input.expectedVersion) throw new AppError("conflict");
    const state = stepTarget(version.state, input.step);
    if (!state) throw new ReleaseRefusedError("state");
    if (input.step === "archive" && (await runningMove(tx, version.id))) throw new ReleaseRefusedError("busy");
    await tx
      .update(projectVersions)
      .set({
        state,
        ...(input.step === "unrelease" && { releasedAt: null }),
        version: sql`${projectVersions.version} + 1`,
      })
      .where(eq(projectVersions.id, version.id));
    await writeAuditEvent(tx, {
      organizationId: project.organizationId,
      event: STEP_EVENTS[input.step],
      actor: { type: "user", userId: user.id },
      target: { type: "version", id: version.id },
      sbuId: project.sbuId,
      requestId: actor?.requestId,
      details: {},
    });
    await announceProjectChange(tx, { projectId: project.id, change: "versions" });
  });
}

/**
 * Deletes a version no item uses (D8). It is kept, marked deleted, so history can still name it.
 * Items being moved into it keep it in use (C2).
 */
export async function deleteVersion(
  database: Database,
  actor: Actor | null,
  input: { versionId: string; expectedVersion: number },
): Promise<void> {
  await withTransaction(database, async (tx) => {
    const { user, project, version } = await requireVersion(tx, actor, input.versionId, "releases.manage", {
      lock: true,
    });
    if (version.version !== input.expectedVersion) throw new AppError("conflict");
    const [used] = await tx
      .select({ itemId: workItemVersions.itemId })
      .from(workItemVersions)
      .where(eq(workItemVersions.versionId, version.id))
      .limit(1);
    if (used) throw new ReleaseRefusedError("in-use");
    if (await runningMove(tx, version.id)) throw new ReleaseRefusedError("busy");
    await tx
      .update(projectVersions)
      .set({ deletedAt: sql`now()`, version: sql`${projectVersions.version} + 1` })
      .where(eq(projectVersions.id, version.id));
    await writeAuditEvent(tx, {
      organizationId: project.organizationId,
      event: "versions.deleted",
      actor: { type: "user", userId: user.id },
      target: { type: "version", id: version.id },
      sbuId: project.sbuId,
      requestId: actor?.requestId,
      details: {},
    });
    await announceProjectChange(tx, { projectId: project.id, change: "versions" });
  });
}

/** Counts of a reader's viewable items with each version as a fix version, by status category (D16). */
async function progressByVersion(tx: Transaction, userId: string, projectId: string, versionIds: readonly string[]) {
  if (versionIds.length === 0) return new Map<string, ReturnType<typeof versionProgress>>();
  const rows = await tx
    .select({
      versionId: workItemVersions.versionId,
      category: workflowStatuses.category,
      count: sql<number>`count(*)::int`,
    })
    .from(workItemVersions)
    .innerJoin(workItems, eq(workItems.id, workItemVersions.itemId))
    .innerJoin(workflowStatuses, eq(workflowStatuses.id, workItems.statusId))
    .where(
      and(
        inArray(workItemVersions.versionId, [...versionIds]),
        eq(workItemVersions.kind, "fix"),
        itemFilter(userId, "project.browse", projectId),
      ),
    )
    .groupBy(workItemVersions.versionId, workflowStatuses.category);
  return new Map(
    versionIds.map((id) => [
      id,
      versionProgress(
        rows
          .filter((row) => row.versionId === id)
          .map((row) => ({ category: row.category as StatusCategory, count: row.count })),
      ),
    ]),
  );
}

function projectHeader(authorized: AuthorizedProject) {
  const { project, permissions } = authorized;
  return {
    id: project.id,
    key: project.key,
    name: project.name,
    color: project.color,
    template: project.template,
    mayAdminister: permissions.has("project.administer"),
  };
}

/** A project's versions in order, with progress over the reader's viewable items (13.4, D7, D16, D18). */
export async function listVersions(database: Database, actor: Actor | null, input: { projectKey: string }) {
  return withTransaction(database, async (tx) => {
    const authorized = await requireProjectPermission(tx, actor, { key: input.projectKey }, "project.browse");
    const { user, project, permissions } = authorized;
    const rows = (
      await tx
        .select()
        .from(projectVersions)
        .where(and(eq(projectVersions.projectId, project.id), isNull(projectVersions.deletedAt)))
    ).sort(compareVersions);
    const progress = await progressByVersion(tx, user.id, project.id, rows.map((row) => row.id));
    const today = await organizationToday(tx, project.organizationId);
    return {
      project: projectHeader(authorized),
      mayManage: permissions.has("releases.manage"),
      today,
      versions: rows.map((row) => ({
        id: row.id,
        name: row.name,
        description: row.description,
        startDate: row.startDate,
        releaseDate: row.releaseDate,
        state: row.state,
        releasedAt: row.releasedAt,
        version: row.version,
        overdue: isOverdue(row.state, row.releaseDate, today),
        progress: progress.get(row.id)!,
      })),
    };
  });
}

/** Items with a version as fix version that the reader can view, as a condition on `work_items`. */
function fixItemsOf(userId: string, projectId: string, versionId: string) {
  return and(
    sql`${workItems.id} in (select v.item_id from work_item_versions v where v.version_id = ${versionId} and v.kind = 'fix')`,
    itemFilter(userId, "project.browse", projectId),
  );
}

/**
 * One version (D14 to D18): details, progress, a page of its viewable items, release notes, and
 * for people who manage releases the versions unfinished items can move to. A move still running
 * is shown with the count of viewable items left (C2).
 */
export async function getVersion(
  database: Database,
  actor: Actor | null,
  input: { projectKey: string; versionId: string; page?: number },
) {
  return withTransaction(database, async (tx) => {
    const authorized = await requireProjectPermission(tx, actor, { key: input.projectKey }, "project.browse");
    const { user, project, permissions } = authorized;
    const [version] = await tx
      .select()
      .from(projectVersions)
      .where(and(eq(projectVersions.id, input.versionId), eq(projectVersions.projectId, project.id)));
    if (!version || version.deletedAt !== null) throw new AppError("not_found");
    const today = await organizationToday(tx, project.organizationId);
    const progress = (await progressByVersion(tx, user.id, project.id, [version.id])).get(version.id)!;

    const total = progress.total;
    const pages = Math.max(1, Math.ceil(total / VERSION_ITEMS_PAGE));
    const page = Math.min(Math.max(1, Math.floor(input.page ?? 1)), pages);
    const category = sql`(case ${workflowStatuses.category} when 'todo' then 0 when 'in_progress' then 1 else 2 end)`;
    const items = await tx
      .select({
        id: workItems.id,
        number: workItems.number,
        summary: workItems.summary,
        typeName: itemTypes.name,
        typeIcon: itemTypes.icon,
        statusName: workflowStatuses.name,
        statusCategory: workflowStatuses.category,
        assigneeName: users.name,
      })
      .from(workItems)
      .innerJoin(itemTypes, eq(itemTypes.id, workItems.itemTypeId))
      .innerJoin(workflowStatuses, eq(workflowStatuses.id, workItems.statusId))
      .leftJoin(users, eq(users.id, workItems.assigneeUserId))
      .where(fixItemsOf(user.id, project.id, version.id))
      .orderBy(category, asc(workItems.number))
      .limit(VERSION_ITEMS_PAGE)
      .offset((page - 1) * VERSION_ITEMS_PAGE);

    // Release notes: the reader's viewable finished items, grouped by type (D17).
    const finished = await tx
      .select({
        number: workItems.number,
        summary: workItems.summary,
        typeId: itemTypes.id,
        typeName: itemTypes.name,
      })
      .from(workItems)
      .innerJoin(itemTypes, eq(itemTypes.id, workItems.itemTypeId))
      .innerJoin(workflowStatuses, eq(workflowStatuses.id, workItems.statusId))
      .where(and(fixItemsOf(user.id, project.id, version.id), eq(workflowStatuses.category, "done")));
    const orderedTypes = (
      await tx.select({ id: itemTypes.id }).from(itemTypes).where(eq(itemTypes.organizationId, project.organizationId)).orderBy(...typeOrder)
    ).map((row) => row.id);
    const notes = groupReleaseNotes(
      finished.map((row) => ({ ...row, key: formatItemKey(project.key, row.number) })),
      orderedTypes,
    );

    const mayManage = permissions.has("releases.manage");
    const move = await runningMove(tx, version.id);
    const otherName = async (id: string) =>
      (await tx.select({ name: projectVersions.name }).from(projectVersions).where(eq(projectVersions.id, id)))[0]?.name ?? "";
    return {
      project: projectHeader(authorized),
      mayManage,
      today,
      version: {
        id: version.id,
        name: version.name,
        description: version.description,
        startDate: version.startDate,
        releaseDate: version.releaseDate,
        state: version.state,
        releasedAt: version.releasedAt,
        version: version.version,
        overdue: isOverdue(version.state, version.releaseDate, today),
      },
      progress,
      /** Viewable items not in a Done status, for the release dialog (D14). */
      unfinished: progress.todo + progress.inProgress,
      page,
      pages,
      items: items.map(({ number, ...item }) => ({ ...item, key: formatItemKey(project.key, number) })),
      notes,
      /** Unreleased versions the unfinished items can move to when this one is released (D14). */
      moveTargets:
        mayManage && version.state === "unreleased"
          ? (
              await tx
                .select({
                  id: projectVersions.id,
                  name: projectVersions.name,
                  startDate: projectVersions.startDate,
                  releaseDate: projectVersions.releaseDate,
                })
                .from(projectVersions)
                .where(
                  and(
                    eq(projectVersions.projectId, project.id),
                    eq(projectVersions.state, "unreleased"),
                    isNull(projectVersions.deletedAt),
                    sql`${projectVersions.id} <> ${version.id}`,
                  ),
                )
            )
              .sort(compareVersions)
              .map(({ id, name }) => ({ id, name }))
          : [],
      /** A release move from or into this version that hasn't finished (C2). */
      moving: move
        ? move.versionId === version.id
          ? { direction: "out" as const, otherName: await otherName(move.targetVersionId) }
          : { direction: "in" as const, otherName: await otherName(move.versionId) }
        : null,
    };
  });
}

// ---------------------------------------------------------------------------------------------
// Components (1.5)

export type ComponentRow = typeof projectComponents.$inferSelect;

async function requireComponent(
  tx: Transaction,
  actor: Actor | null,
  componentId: string,
): Promise<AuthorizedProject & { component: ComponentRow }> {
  const user = await requireUser(tx, actor);
  const [found] = await tx
    .select({ projectId: projectComponents.projectId, organizationId: projectComponents.organizationId })
    .from(projectComponents)
    .where(eq(projectComponents.id, componentId));
  if (!found || found.organizationId !== user.organizationId) throw new AppError("not_found");
  const authorized = await requireProjectPermission(tx, actor, { id: found.projectId }, "project.administer");
  const [component] = await tx
    .select()
    .from(projectComponents)
    .where(eq(projectComponents.id, componentId))
    .for("update");
  if (!component || component.deletedAt !== null) throw new AppError("not_found");
  return { ...authorized, component };
}

export type ComponentDetails = {
  name: string;
  description: string;
  defaultAssigneeUserId: string | null;
};

/** Checked details (D1, D3): the default assignee must be active and able to be assigned in the project. */
async function checkComponentDetails(tx: Transaction, projectId: string, details: ComponentDetails) {
  const name = normalizeReleaseName(details.name);
  const description = normalizeReleaseDescription(details.description);
  if (!name || description === null) throw new AppError("validation_failed");
  if (details.defaultAssigneeUserId) {
    const [person] = await tx
      .select({ id: users.id })
      .from(users)
      .where(
        and(
          eq(users.id, details.defaultAssigneeUserId),
          eq(users.status, "active"),
          holdsOnProject(sql`${users.id}`, projectId, "items.be-assigned"),
        ),
      );
    if (!person) throw new AppError("validation_failed");
  }
  return { name, description, defaultAssigneeUserId: details.defaultAssigneeUserId };
}

/** Creates a component (1.5, D1, D2), with `project.administer`. */
export async function createComponent(
  database: Database,
  actor: Actor | null,
  input: { projectId: string; details: ComponentDetails },
): Promise<{ componentId: string }> {
  return naming(() =>
    withTransaction(database, async (tx) => {
      const { project } = await requireProjectPermission(tx, actor, { id: input.projectId }, "project.administer", {
        lock: true,
      });
      const details = await checkComponentDetails(tx, project.id, input.details);
      const [{ total }] = await tx
        .select({ total: count() })
        .from(projectComponents)
        .where(and(eq(projectComponents.projectId, project.id), isNull(projectComponents.deletedAt)));
      if (total >= MAX_COMPONENTS) throw new ReleaseRefusedError("limit");
      const [component] = await tx
        .insert(projectComponents)
        .values({ organizationId: project.organizationId, projectId: project.id, ...details })
        .returning({ id: projectComponents.id });
      await announceProjectChange(tx, { projectId: project.id, change: "components" });
      return { componentId: component.id };
    }),
  );
}

/** Renames, describes or changes the default assignee of a component (D1, D3). */
export async function updateComponent(
  database: Database,
  actor: Actor | null,
  input: { componentId: string; expectedVersion: number; details: ComponentDetails },
): Promise<void> {
  await naming(() =>
    withTransaction(database, async (tx) => {
      const { project, component } = await requireComponent(tx, actor, input.componentId);
      if (component.version !== input.expectedVersion) throw new AppError("conflict");
      const details = await checkComponentDetails(tx, project.id, input.details);
      await tx
        .update(projectComponents)
        .set({ ...details, version: sql`${projectComponents.version} + 1` })
        .where(eq(projectComponents.id, component.id));
      await announceProjectChange(tx, { projectId: project.id, change: "components" });
    }),
  );
}

/** Deletes a component no item uses (D5), kept marked deleted so history can still name it. */
export async function deleteComponent(
  database: Database,
  actor: Actor | null,
  input: { componentId: string; expectedVersion: number },
): Promise<void> {
  await withTransaction(database, async (tx) => {
    const { user, project, component } = await requireComponent(tx, actor, input.componentId);
    if (component.version !== input.expectedVersion) throw new AppError("conflict");
    const [used] = await tx
      .select({ itemId: workItemComponents.itemId })
      .from(workItemComponents)
      .where(eq(workItemComponents.componentId, component.id))
      .limit(1);
    if (used) throw new ReleaseRefusedError("in-use");
    await tx
      .update(projectComponents)
      .set({ deletedAt: sql`now()`, version: sql`${projectComponents.version} + 1` })
      .where(eq(projectComponents.id, component.id));
    await writeAuditEvent(tx, {
      organizationId: project.organizationId,
      event: "components.deleted",
      actor: { type: "user", userId: user.id },
      target: { type: "component", id: component.id },
      sbuId: project.sbuId,
      requestId: actor?.requestId,
      details: {},
    });
    await announceProjectChange(tx, { projectId: project.id, change: "components" });
  });
}

/**
 * A project's components by name (D18): description, default assignee (and whether they can still
 * be assigned, D3) and the count of the reader's viewable items with each.
 */
export async function listComponents(database: Database, actor: Actor | null, input: { projectKey: string }) {
  return withTransaction(database, async (tx) => {
    const authorized = await requireProjectPermission(tx, actor, { key: input.projectKey }, "project.browse");
    const { user, project, permissions } = authorized;
    const rows = await tx
      .select({
        id: projectComponents.id,
        name: projectComponents.name,
        description: projectComponents.description,
        version: projectComponents.version,
        defaultAssigneeUserId: projectComponents.defaultAssigneeUserId,
        defaultAssigneeName: users.name,
        assignable: sql<boolean>`(${users.status} = 'active' and ${holdsOnProject(sql`${users.id}`, project.id, "items.be-assigned")})`,
      })
      .from(projectComponents)
      .leftJoin(users, eq(users.id, projectComponents.defaultAssigneeUserId))
      .where(and(eq(projectComponents.projectId, project.id), isNull(projectComponents.deletedAt)));
    const counts =
      rows.length === 0
        ? []
        : await tx
            .select({ componentId: workItemComponents.componentId, count: sql<number>`count(*)::int` })
            .from(workItemComponents)
            .where(
              and(
                inArray(workItemComponents.componentId, rows.map((row) => row.id)),
                sql`${workItemComponents.itemId} in ${visibleInProject(user.id, project.id)}`,
              ),
            )
            .groupBy(workItemComponents.componentId);
    return {
      project: projectHeader(authorized),
      mayManage: permissions.has("project.administer"),
      components: rows.sort(compareNames).map((row) => ({
        id: row.id,
        name: row.name,
        description: row.description,
        version: row.version,
        defaultAssignee: row.defaultAssigneeUserId
          ? {
              id: row.defaultAssigneeUserId,
              name: row.defaultAssigneeName ?? "",
              assignable: Boolean(row.assignable),
            }
          : null,
        items: counts.find((entry) => entry.componentId === row.id)?.count ?? 0,
      })),
    };
  });
}

