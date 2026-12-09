import { and, eq, inArray, sql } from "drizzle-orm";

import type { Database } from "@/db";
import { backgroundJobs, projectKeyHistory, projects, sprints, itemKeyHistory } from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import { withTransaction, type Transaction } from "@/infrastructure/transactions/with-transaction";
import { updateVersioned } from "@/infrastructure/transactions/update-versioned";
import { writeAuditEvent } from "@/modules/auditing/write-audit-event";
import { announceProjectChange } from "@/modules/live-updates/live-events";
import { requireUser, type Actor } from "@/modules/permissions/authorize";
import { requireProjectPermission } from "@/modules/permissions/project-access";

import { normalizeNewKey } from "./lifecycle-rules";

type ProjectRow = typeof projects.$inferSelect;

function about(actor: Actor, project: ProjectRow) {
  return {
    organizationId: project.organizationId,
    actor: { type: "user" as const, userId: actor.userId },
    target: { type: "project", id: project.id },
    sbuId: project.sbuId,
    requestId: actor.requestId,
  };
}

/**
 * Takes turns for everything that gives out or frees a project key in one organization: creating a
 * project, changing a key. A key held by a project or kept as an old key can't be given out twice.
 */
export async function lockProjectKeys(tx: Transaction, organizationId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`project-keys:${organizationId}`}))`);
}

/**
 * Whether a key can go to a new project: no project holds it, no project kept it as an old key, and
 * no item moved out of a project with it (old item keys are never reused, Phase 18 C1).
 */
export async function projectKeyIsFree(tx: Transaction, organizationId: string, key: string): Promise<boolean> {
  const [project] = await tx
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.organizationId, organizationId), eq(projects.key, key)));
  if (project) return false;
  const [history] = await tx
    .select({ id: projectKeyHistory.id })
    .from(projectKeyHistory)
    .where(and(eq(projectKeyHistory.organizationId, organizationId), eq(projectKeyHistory.oldKey, key)));
  if (history) return false;
  const [moved] = await tx
    .select({ id: itemKeyHistory.id })
    .from(itemKeyHistory)
    .where(and(eq(itemKeyHistory.organizationId, organizationId), eq(itemKeyHistory.oldProjectKey, key)));
  return !moved;
}

/**
 * Archives a project (1.6, Phase 18 D1, D2, D4): read only and hidden from pickers. Refused while a
 * sprint is active or a background job for the project waits or runs.
 */
export async function archiveProject(
  database: Database,
  actor: Actor | null,
  input: { projectId: string },
): Promise<void> {
  await withTransaction(database, async (tx) => {
    const { user, project } = await requireProjectPermission(
      tx,
      actor,
      { id: input.projectId },
      "project.administer",
      { lock: true },
    );
    const [active] = await tx
      .select({ id: sprints.id })
      .from(sprints)
      .where(and(eq(sprints.projectId, project.id), eq(sprints.state, "active")));
    if (active) throw new AppError("not_possible");
    // Jobs name the project by ID in their input; IDs are unguessable text, so a match is a real one.
    const [running] = await tx
      .select({ id: backgroundJobs.id })
      .from(backgroundJobs)
      .where(
        and(
          eq(backgroundJobs.organizationId, user.organizationId),
          inArray(backgroundJobs.status, ["queued", "running"]),
          sql`${backgroundJobs.input}::text like ${`%${project.id}%`}`,
        ),
      );
    if (running) throw new AppError("not_possible");
    await tx
      .update(projects)
      .set({ archivedAt: sql`now()`, archivedByUserId: user.id, version: sql`${projects.version} + 1` })
      .where(eq(projects.id, project.id));
    await writeAuditEvent(tx, { ...about(actor!, project), event: "projects.archived", details: {} });
    await announceProjectChange(tx, { projectId: project.id, change: "archived" });
  });
}

/** Restores an archived project (D6). The one change an archived project accepts. */
export async function restoreProject(
  database: Database,
  actor: Actor | null,
  input: { projectId: string },
): Promise<void> {
  await withTransaction(database, async (tx) => {
    const { project } = await requireProjectPermission(
      tx,
      actor,
      { id: input.projectId },
      "project.administer",
      { lock: true, allowArchived: true },
    );
    if (!project.archivedAt) throw new AppError("conflict");
    await tx
      .update(projects)
      .set({ archivedAt: null, archivedByUserId: null, version: sql`${projects.version} + 1` })
      .where(eq(projects.id, project.id));
    await writeAuditEvent(tx, { ...about(actor!, project), event: "projects.restored", details: {} });
    await announceProjectChange(tx, { projectId: project.id, change: "archived" });
  });
}

export type ChangeKeyResult = { outcome: "changed"; key: string } | { outcome: "key-taken" } | { outcome: "same" };

/**
 * Changes a project's key (1.7, D7). The old key keeps working as a redirect for people who can
 * browse the project, and no other project can take it. A project may go back to a key it had.
 */
export async function changeProjectKey(
  database: Database,
  actor: Actor | null,
  input: { projectId: string; newKey: string; expectedVersion: number },
): Promise<ChangeKeyResult> {
  const newKey = normalizeNewKey(input.newKey);
  if (!newKey) throw new AppError("validation_failed");
  return withTransaction(database, async (tx) => {
    const { user, project } = await requireProjectPermission(
      tx,
      actor,
      { id: input.projectId },
      "project.administer",
      { lock: true },
    );
    if (newKey === project.key) return { outcome: "same" };
    await lockProjectKeys(tx, user.organizationId);
    const [own] = await tx
      .select({ id: projectKeyHistory.id })
      .from(projectKeyHistory)
      .where(
        and(
          eq(projectKeyHistory.organizationId, user.organizationId),
          eq(projectKeyHistory.oldKey, newKey),
          eq(projectKeyHistory.projectId, project.id),
        ),
      );
    if (own) {
      await tx.delete(projectKeyHistory).where(eq(projectKeyHistory.id, own.id));
    } else if (!(await projectKeyIsFree(tx, user.organizationId, newKey))) {
      return { outcome: "key-taken" };
    }
    await tx.insert(projectKeyHistory).values({
      organizationId: user.organizationId,
      projectId: project.id,
      oldKey: project.key,
    });
    await updateVersioned(tx, projects, { id: project.id, expectedVersion: input.expectedVersion }, { key: newKey });
    await writeAuditEvent(tx, {
      ...about(actor!, project),
      event: "projects.key-changed",
      details: { from: project.key, to: newKey },
    });
    return { outcome: "changed", key: newKey };
  });
}

/**
 * The current key of a project that once had this one, for redirecting an old address. Only for
 * someone who can browse the project; everyone else gets null, like a key that never existed (C1).
 */
export async function currentKeyForOldKey(
  database: Database,
  actor: Actor | null,
  oldKey: string,
): Promise<string | null> {
  return withTransaction(database, async (tx) => {
    const user = await requireUser(tx, actor);
    const [found] = await tx
      .select({ projectId: projectKeyHistory.projectId })
      .from(projectKeyHistory)
      .where(and(eq(projectKeyHistory.organizationId, user.organizationId), eq(projectKeyHistory.oldKey, oldKey)));
    if (!found) return null;
    try {
      const { project } = await requireProjectPermission(tx, actor, { id: found.projectId }, "project.browse");
      return project.key;
    } catch (error) {
      if (error instanceof AppError && error.code === "not_found") return null;
      throw error;
    }
  });
}
