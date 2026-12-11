import { and, asc, count, desc, eq, gte, isNull, max, sql } from "drizzle-orm";

import type { Database } from "@/db";
import {
  codeHostDeliveries,
  codeHostInstallations,
  codeHostRepositories,
  codeHostRepositoryProjects,
  projects,
} from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import { queueJob } from "@/infrastructure/jobs/queue-job";
import { writeOutboxEvent } from "@/infrastructure/outbox/write-outbox-event";
import { withTransaction, type Transaction } from "@/infrastructure/transactions/with-transaction";
import { writeAuditEvent } from "@/modules/auditing/write-audit-event";
import { requirePermission, type Actor } from "@/modules/permissions/authorize";
import { requireProjectPermission } from "@/modules/permissions/project-access";

import { maySyncAgain } from "./code-host-rules";
import { codeHostEventDefinitions } from "./code-host-event-definitions";
import { codeHostJobKinds, DISCONNECT_JOB } from "./disconnect-job";

/**
 * Which repositories feed which projects (Phase 23 D6, D7, D25). Organization admins with
 * `code-hosts.manage` connect and disconnect them without any access to the projects' items; project
 * admins see their project's list, read only.
 */

/** A command refused by the integration's rules: "Sync again" too soon (D5), or an unavailable repository. */
export class CodeHostRefusedError extends AppError {
  constructor(readonly reason: "too-soon" | "unavailable") {
    super("conflict");
    this.name = "CodeHostRefusedError";
  }
}

export type GitHubSetup = {
  installations: {
    id: string;
    login: string;
    type: string;
    suspended: boolean;
    removed: boolean;
    repositories: {
      id: string;
      fullName: string;
      private: boolean;
      available: boolean;
      lastSyncedAt: Date | null;
      lastDeliveryAt: Date | null;
      mayResyncAt: Date | null;
      projects: { id: string; key: string; name: string }[];
    }[];
  }[];
  /** Projects a repository may be connected to: every project that isn't archived. */
  projects: { id: string; key: string; name: string }[];
  deliveries: { lastReceivedAt: Date | null; failedThisWeek: number; waiting: number };
};

/** The GitHub settings screen (D25), for people with `code-hosts.manage`. */
export async function getGitHubSetup(database: Database, actor: Actor | null): Promise<GitHubSetup> {
  return withTransaction(database, async (tx) => {
    const user = await requirePermission(tx, actor, "code-hosts.manage");
    const organizationId = user.organizationId;
    const installations = await tx
      .select()
      .from(codeHostInstallations)
      .where(eq(codeHostInstallations.organizationId, organizationId))
      .orderBy(asc(codeHostInstallations.accountLogin));
    const repositories = await tx
      .select()
      .from(codeHostRepositories)
      .where(eq(codeHostRepositories.organizationId, organizationId))
      .orderBy(asc(sql`lower(${codeHostRepositories.fullName})`));
    const connections = await tx
      .select({
        repositoryId: codeHostRepositoryProjects.repositoryId,
        id: projects.id,
        key: projects.key,
        name: projects.name,
      })
      .from(codeHostRepositoryProjects)
      .innerJoin(projects, eq(projects.id, codeHostRepositoryProjects.projectId))
      .where(eq(codeHostRepositoryProjects.organizationId, organizationId))
      .orderBy(asc(projects.key));
    const choices = await tx
      .select({ id: projects.id, key: projects.key, name: projects.name })
      .from(projects)
      .where(and(eq(projects.organizationId, organizationId), isNull(projects.archivedAt)))
      .orderBy(asc(projects.key));
    const [received] = await tx
      .select({ last: max(codeHostDeliveries.receivedAt) })
      .from(codeHostDeliveries)
      .where(eq(codeHostDeliveries.organizationId, organizationId));
    const [failed] = await tx
      .select({ count: count() })
      .from(codeHostDeliveries)
      .where(
        and(
          eq(codeHostDeliveries.organizationId, organizationId),
          eq(codeHostDeliveries.status, "failed"),
          gte(codeHostDeliveries.receivedAt, sql`now() - interval '7 days'`),
        ),
      );
    // Still waiting a quarter of an hour after arriving: the outbox is retrying, or has given up.
    const [waiting] = await tx
      .select({ count: count() })
      .from(codeHostDeliveries)
      .where(
        and(
          eq(codeHostDeliveries.organizationId, organizationId),
          eq(codeHostDeliveries.status, "pending"),
          sql`${codeHostDeliveries.receivedAt} < now() - interval '15 minutes'`,
        ),
      );
    const now = new Date();
    return {
      installations: installations.map((installation) => ({
        id: installation.id,
        login: installation.accountLogin,
        type: installation.accountType,
        suspended: installation.suspended,
        removed: installation.removedAt !== null,
        repositories: repositories
          .filter((repository) => repository.installationId === installation.id)
          .map((repository) => ({
            id: repository.id,
            fullName: repository.fullName,
            private: repository.private,
            available: repository.available,
            lastSyncedAt: repository.lastSyncedAt,
            lastDeliveryAt: repository.lastDeliveryAt,
            mayResyncAt:
              maySyncAgain(repository.syncRequestedAt, now) || !repository.syncRequestedAt
                ? null
                : new Date(repository.syncRequestedAt.getTime() + 10 * 60_000),
            projects: connections
              .filter((connection) => connection.repositoryId === repository.id)
              .map(({ id, key, name }) => ({ id, key, name })),
          })),
      })),
      projects: choices,
      deliveries: {
        lastReceivedAt: received?.last ?? null,
        failedThisWeek: failed?.count ?? 0,
        waiting: waiting?.count ?? 0,
      },
    };
  });
}

async function repositoryIn(tx: Transaction, organizationId: string, repositoryId: string, lock = false) {
  const query = tx
    .select()
    .from(codeHostRepositories)
    .where(and(eq(codeHostRepositories.id, repositoryId), eq(codeHostRepositories.organizationId, organizationId)))
    .$dynamic();
  const [repository] = lock ? await query.for("no key update") : await query;
  if (!repository) throw new AppError("not_found");
  return repository;
}

async function projectIn(tx: Transaction, organizationId: string, projectId: string) {
  const [project] = await tx
    .select({ id: projects.id, sbuId: projects.sbuId, archivedAt: projects.archivedAt })
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.organizationId, organizationId)));
  if (!project) throw new AppError("not_found");
  return project;
}

/**
 * Connects a repository to a project and catches it up (D5, D6). Connecting it again changes
 * nothing. An archived project can't be connected (Phase 18 D2).
 */
export async function connectRepository(
  database: Database,
  actor: Actor | null,
  input: { repositoryId: string; projectId: string },
): Promise<{ connected: boolean }> {
  return withTransaction(database, async (tx) => {
    const user = await requirePermission(tx, actor, "code-hosts.manage");
    const repository = await repositoryIn(tx, user.organizationId, input.repositoryId, true);
    const project = await projectIn(tx, user.organizationId, input.projectId);
    if (project.archivedAt) throw new AppError("archived");
    if (!repository.available) throw new CodeHostRefusedError("unavailable");
    const [row] = await tx
      .insert(codeHostRepositoryProjects)
      .values({
        organizationId: user.organizationId,
        repositoryId: repository.id,
        projectId: project.id,
        connectedByUserId: user.id,
      })
      .onConflictDoNothing()
      .returning({ projectId: codeHostRepositoryProjects.projectId });
    if (!row) return { connected: false };
    await tx
      .update(codeHostRepositories)
      .set({ syncRequestedAt: sql`now()` })
      .where(eq(codeHostRepositories.id, repository.id));
    await writeOutboxEvent(tx, codeHostEventDefinitions, {
      organizationId: user.organizationId,
      event: "code-hosts.sync-repository",
      payload: { repositoryId: repository.id },
    });
    await writeAuditEvent(tx, {
      organizationId: user.organizationId,
      event: "code-hosts.repository-connected",
      actor: { type: "user", userId: user.id },
      target: { type: "code_host_repository", id: repository.id },
      sbuId: project.sbuId,
      requestId: actor?.requestId,
      details: { projectId: project.id },
    });
    return { connected: true };
  });
}

/**
 * Disconnects a repository from a project (D13). The connection ends at once; a background job then
 * removes its links to the project's items, and whatever no project uses any more.
 */
export async function disconnectRepository(
  database: Database,
  actor: Actor | null,
  input: { repositoryId: string; projectId: string },
): Promise<{ disconnected: boolean }> {
  return withTransaction(database, async (tx) => {
    const user = await requirePermission(tx, actor, "code-hosts.manage");
    const repository = await repositoryIn(tx, user.organizationId, input.repositoryId, true);
    const project = await projectIn(tx, user.organizationId, input.projectId);
    const [row] = await tx
      .delete(codeHostRepositoryProjects)
      .where(
        and(
          eq(codeHostRepositoryProjects.repositoryId, repository.id),
          eq(codeHostRepositoryProjects.projectId, project.id),
        ),
      )
      .returning({ projectId: codeHostRepositoryProjects.projectId });
    if (!row) return { disconnected: false };
    await queueJob(tx, codeHostJobKinds, {
      organizationId: user.organizationId,
      kind: DISCONNECT_JOB,
      input: { repositoryId: repository.id, projectId: project.id },
      requestedByUserId: user.id,
    });
    await writeAuditEvent(tx, {
      organizationId: user.organizationId,
      event: "code-hosts.repository-disconnected",
      actor: { type: "user", userId: user.id },
      target: { type: "code_host_repository", id: repository.id },
      sbuId: project.sbuId,
      requestId: actor?.requestId,
      details: { projectId: project.id },
    });
    return { disconnected: true };
  });
}

/** "Sync again": a catch-up, at most once every 10 minutes per repository (D5). */
export async function syncAgain(database: Database, actor: Actor | null, input: { repositoryId: string }): Promise<void> {
  await withTransaction(database, async (tx) => {
    const user = await requirePermission(tx, actor, "code-hosts.manage");
    const repository = await repositoryIn(tx, user.organizationId, input.repositoryId, true);
    const [{ now }] = await tx.execute<{ now: Date }>(sql`select now() as now`);
    if (!repository.available) throw new CodeHostRefusedError("unavailable");
    if (!maySyncAgain(repository.syncRequestedAt, new Date(now))) throw new CodeHostRefusedError("too-soon");
    await tx
      .update(codeHostRepositories)
      .set({ syncRequestedAt: sql`now()` })
      .where(eq(codeHostRepositories.id, repository.id));
    await writeOutboxEvent(tx, codeHostEventDefinitions, {
      organizationId: user.organizationId,
      event: "code-hosts.sync-repository",
      payload: { repositoryId: repository.id },
    });
    await writeAuditEvent(tx, {
      organizationId: user.organizationId,
      event: "code-hosts.sync-requested",
      actor: { type: "user", userId: user.id },
      target: { type: "code_host_repository", id: repository.id },
      requestId: actor?.requestId,
      details: {},
    });
  });
}

/** "Refresh from GitHub": reads the App's installations and repositories again (D25). */
export async function refreshFromGitHub(database: Database, actor: Actor | null): Promise<void> {
  await withTransaction(database, async (tx) => {
    const user = await requirePermission(tx, actor, "code-hosts.manage");
    await writeOutboxEvent(tx, codeHostEventDefinitions, {
      organizationId: user.organizationId,
      event: "code-hosts.refresh-installations",
      payload: {},
    });
    await writeAuditEvent(tx, {
      organizationId: user.organizationId,
      event: "code-hosts.refresh-requested",
      actor: { type: "user", userId: user.id },
      target: { type: "organization", id: user.organizationId },
      requestId: actor?.requestId,
      details: {},
    });
  });
}

export type ProjectRepository = {
  fullName: string;
  htmlUrl: string | null;
  available: boolean;
  lastSyncedAt: Date | null;
  lastDeliveryAt: Date | null;
  connectedAt: Date;
};

/** A project's connected repositories, read only, for people who administer it (D25). */
export async function listProjectRepositories(
  database: Database,
  actor: Actor | null,
  projectId: string,
): Promise<ProjectRepository[]> {
  return withTransaction(database, async (tx) => {
    await requireProjectPermission(tx, actor, { id: projectId }, "project.administer", { allowArchived: true });
    return tx
      .select({
        fullName: codeHostRepositories.fullName,
        htmlUrl: codeHostRepositories.htmlUrl,
        available: codeHostRepositories.available,
        lastSyncedAt: codeHostRepositories.lastSyncedAt,
        lastDeliveryAt: codeHostRepositories.lastDeliveryAt,
        connectedAt: codeHostRepositoryProjects.connectedAt,
      })
      .from(codeHostRepositoryProjects)
      .innerJoin(codeHostRepositories, eq(codeHostRepositories.id, codeHostRepositoryProjects.repositoryId))
      .where(eq(codeHostRepositoryProjects.projectId, projectId))
      .orderBy(desc(codeHostRepositoryProjects.connectedAt));
  });
}
