import { and, eq, inArray, notInArray, sql } from "drizzle-orm";

import {
  codeHostBranches,
  codeHostBranchItems,
  codeHostCommitItems,
  codeHostCommits,
  codeHostInstallations,
  codeHostPullRequestItems,
  codeHostPullRequests,
  codeHostRepositories,
  codeHostRepositoryProjects,
  workItems,
} from "@/db/schema";
import type { Transaction } from "@/infrastructure/transactions/with-transaction";
import { announceItemChange } from "@/modules/live-updates/live-events";

import { findKeys, MAX_LOGIN } from "./code-host-rules";
import type { DeliveredCommit, DeliveredPullRequest } from "./delivery-rules";

/**
 * Writing what GitHub reports and linking it to items (Phase 23 D7 to D11). Every function runs in
 * the caller's transaction and makes no network calls. Links are by item ID (D9), and only to items
 * in projects the repository is connected to (D10); access is decided when they are read (D14).
 */

/** An item a key resolved to, with what a live event needs. */
export type LinkedItem = { itemId: string; projectId: string; parentId: string | null };

/** Items whose GitHub activity changed, told to open item screens after commit (D20). */
export class ChangedItems {
  private readonly items = new Map<string, LinkedItem>();

  add(...items: (LinkedItem | undefined)[]): void {
    for (const item of items) if (item) this.items.set(item.itemId, item);
  }

  get size(): number {
    return this.items.size;
  }

  async announce(tx: Transaction): Promise<void> {
    for (const item of this.items.values()) {
      await announceItemChange(tx, { ...item, change: "development" });
    }
  }
}

type RepositoryFacts = {
  id: number;
  fullName: string;
  defaultBranch?: string | null;
  htmlUrl?: string | null;
  private: boolean;
};

/** The installation's row, made when first heard of. Returns its ID. */
export async function saveInstallation(
  tx: Transaction,
  organizationId: string,
  installation: { githubInstallationId: number; login: string; type: string; suspended?: boolean },
): Promise<string> {
  const [row] = await tx
    .insert(codeHostInstallations)
    .values({
      organizationId,
      githubInstallationId: installation.githubInstallationId,
      accountLogin: installation.login.slice(0, MAX_LOGIN),
      accountType: installation.type.slice(0, 40),
      suspended: installation.suspended ?? false,
    })
    .onConflictDoUpdate({
      target: [codeHostInstallations.organizationId, codeHostInstallations.githubInstallationId],
      set: {
        accountLogin: installation.login.slice(0, MAX_LOGIN),
        accountType: installation.type.slice(0, 40),
        ...(installation.suspended !== undefined && { suspended: installation.suspended }),
        removedAt: null,
        updatedAt: sql`now()`,
      },
    })
    .returning({ id: codeHostInstallations.id });
  return row.id;
}

/**
 * An installation known only from a repository's delivery: its account is the repository's owner.
 * An existing row is left as it is.
 */
export async function installationFor(
  tx: Transaction,
  organizationId: string,
  githubInstallationId: number,
  fullName: string,
): Promise<string> {
  const [existing] = await tx
    .select({ id: codeHostInstallations.id })
    .from(codeHostInstallations)
    .where(
      and(
        eq(codeHostInstallations.organizationId, organizationId),
        eq(codeHostInstallations.githubInstallationId, githubInstallationId),
      ),
    );
  if (existing) return existing.id;
  return saveInstallation(tx, organizationId, {
    githubInstallationId,
    login: fullName.split("/")[0] || String(githubInstallationId),
    type: "Organization",
  });
}

/** A repository's row, made or brought up to date. Returns its ID. */
export async function saveRepository(
  tx: Transaction,
  organizationId: string,
  installationId: string,
  repository: RepositoryFacts,
  options: { delivered?: boolean } = {},
): Promise<string> {
  const facts = {
    installationId,
    fullName: repository.fullName,
    private: repository.private,
    available: true,
    ...(repository.defaultBranch !== undefined && { defaultBranch: repository.defaultBranch }),
    ...(repository.htmlUrl !== undefined && { htmlUrl: repository.htmlUrl }),
  };
  const [row] = await tx
    .insert(codeHostRepositories)
    .values({
      organizationId,
      githubRepositoryId: repository.id,
      ...facts,
      ...(options.delivered && { lastDeliveryAt: sql`now()` }),
    })
    .onConflictDoUpdate({
      target: [codeHostRepositories.organizationId, codeHostRepositories.githubRepositoryId],
      set: {
        ...facts,
        updatedAt: sql`now()`,
        ...(options.delivered && { lastDeliveryAt: sql`now()` }),
      },
    })
    .returning({ id: codeHostRepositories.id });
  return row.id;
}

/** Marks repositories the App can no longer read. Their connections stay (D27). */
export async function markUnavailable(tx: Transaction, organizationId: string, githubRepositoryIds: number[]): Promise<void> {
  if (githubRepositoryIds.length === 0) return;
  await tx
    .update(codeHostRepositories)
    .set({ available: false, updatedAt: sql`now()` })
    .where(
      and(
        eq(codeHostRepositories.organizationId, organizationId),
        inArray(codeHostRepositories.githubRepositoryId, githubRepositoryIds),
      ),
    );
}

/** Whether a repository is connected to any project. */
export async function isConnected(tx: Transaction, repositoryId: string): Promise<boolean> {
  const [row] = await tx
    .select({ projectId: codeHostRepositoryProjects.projectId })
    .from(codeHostRepositoryProjects)
    .where(eq(codeHostRepositoryProjects.repositoryId, repositoryId))
    .limit(1);
  return Boolean(row);
}

/**
 * The items some keys name, among the projects the repository is connected to (D9, D10). An old key,
 * from a move or a project key change, resolves as the item's address does. Unknown keys, and items
 * in other projects, are left out.
 */
export async function resolveKeys(
  tx: Transaction,
  organizationId: string,
  repositoryId: string,
  keys: readonly string[],
): Promise<Map<string, LinkedItem>> {
  const resolved = new Map<string, LinkedItem>();
  const wanted = [...new Set(keys)].flatMap((key) => {
    const match = /^([A-Z]{2,10})-([1-9]\d{0,8})$/.exec(key);
    return match ? [{ projectKey: match[1], number: Number(match[2]) }] : [];
  });
  for (let start = 0; start < wanted.length; start += 500) {
    const piece = wanted.slice(start, start + 500);
    const projectKeys = sql`array[${sql.join(piece.map((key) => sql`${key.projectKey}::text`), sql`, `)}]::text[]`;
    const numbers = sql`array[${sql.join(piece.map((key) => sql`${key.number}::int`), sql`, `)}]::int[]`;
    const rows = await tx.execute<{ key: string; item_id: string; project_id: string; parent_id: string | null }>(sql`
      select w.project_key || '-' || w.number as key, found.id as item_id, found.project_id, found.parent_id
      from unnest(${projectKeys}, ${numbers}) as w(project_key, number)
      join lateral (
        select * from (
          select 1 as rank, i.id, i.project_id, i.parent_id
          from work_items i join projects p on p.id = i.project_id
          where p.organization_id = ${organizationId} and p.key = w.project_key and i.number = w.number
          union all
          select 2, i.id, i.project_id, i.parent_id
          from item_key_history h join work_items i on i.id = h.item_id
          where h.organization_id = ${organizationId} and h.old_project_key = w.project_key and h.old_number = w.number
          union all
          select 3, i.id, i.project_id, i.parent_id
          from project_key_history pk join work_items i on i.project_id = pk.project_id and i.number = w.number
          where pk.organization_id = ${organizationId} and pk.old_key = w.project_key
        ) candidates
        order by rank
        limit 1
      ) found on true
      where found.project_id in (
        select project_id from code_host_repository_projects where repository_id = ${repositoryId}
      )
    `);
    for (const row of rows) {
      resolved.set(row.key, { itemId: row.item_id, projectId: row.project_id, parentId: row.parent_id });
    }
  }
  return resolved;
}

function itemsFor(resolved: Map<string, LinkedItem>, ...texts: string[]): LinkedItem[] {
  const items = new Map<string, LinkedItem>();
  for (const { key } of findKeys(...texts)) {
    const item = resolved.get(key);
    if (item) items.set(item.itemId, item);
  }
  return [...items.values()];
}

const linkedColumns = {
  itemId: workItems.id,
  projectId: workItems.projectId,
  parentId: workItems.parentId,
};

/**
 * Commits that name items (D8). A commit already kept keeps its row and gains any new links; a
 * commit that links to nothing here isn't kept.
 */
export async function saveCommits(
  tx: Transaction,
  organizationId: string,
  repositoryId: string,
  commits: readonly DeliveredCommit[],
  resolved: Map<string, LinkedItem>,
  changed: ChangedItems,
): Promise<number> {
  let saved = 0;
  for (const commit of commits) {
    const items = itemsFor(resolved, commit.message);
    if (items.length === 0) continue;
    const [row] = await tx
      .insert(codeHostCommits)
      .values({
        organizationId,
        repositoryId,
        sha: commit.sha,
        message: commit.message,
        authorName: commit.authorName,
        authorLogin: commit.authorLogin,
        committedAt: new Date(commit.committedAt),
        htmlUrl: commit.htmlUrl,
      })
      .onConflictDoUpdate({
        target: [codeHostCommits.repositoryId, codeHostCommits.sha],
        // Nothing about a commit changes; this only returns the row.
        set: { sha: sql`excluded.sha` },
      })
      .returning({ id: codeHostCommits.id });
    const added = await tx
      .insert(codeHostCommitItems)
      .values(items.map((item) => ({ organizationId, commitId: row.id, itemId: item.itemId })))
      .onConflictDoNothing()
      .returning({ itemId: codeHostCommitItems.itemId });
    const addedIds = new Set(added.map((link) => link.itemId));
    changed.add(...items.filter((item) => addedIds.has(item.itemId)));
    saved += 1;
  }
  return saved;
}

/**
 * A branch whose name names items (D8). Its head follows the latest push (D28); a branch that names
 * nothing here isn't kept. `headSha` undefined leaves a known head as it is.
 */
export async function saveBranch(
  tx: Transaction,
  organizationId: string,
  repositoryId: string,
  branch: { name: string; headSha?: string | null },
  resolved: Map<string, LinkedItem>,
  changed: ChangedItems,
): Promise<void> {
  const items = itemsFor(resolved, branch.name);
  if (items.length === 0) return;
  const [row] = await tx
    .insert(codeHostBranches)
    .values({ organizationId, repositoryId, name: branch.name, headSha: branch.headSha ?? null })
    .onConflictDoUpdate({
      target: [codeHostBranches.repositoryId, codeHostBranches.name],
      set: {
        ...(branch.headSha !== undefined && { headSha: branch.headSha }),
        updatedAt: sql`now()`,
      },
    })
    .returning({ id: codeHostBranches.id });
  const added = await tx
    .insert(codeHostBranchItems)
    .values(items.map((item) => ({ organizationId, branchId: row.id, itemId: item.itemId })))
    .onConflictDoNothing()
    .returning({ itemId: codeHostBranchItems.itemId });
  // A new head shows on the items' screens too.
  if (added.length > 0 || branch.headSha !== undefined) changed.add(...items);
}

/** A branch GitHub deleted (D13, D28). Its commits stay. */
export async function removeBranch(
  tx: Transaction,
  repositoryId: string,
  name: string,
  changed: ChangedItems,
): Promise<void> {
  const [row] = await tx
    .select({ id: codeHostBranches.id })
    .from(codeHostBranches)
    .where(and(eq(codeHostBranches.repositoryId, repositoryId), eq(codeHostBranches.name, name)));
  if (!row) return;
  changed.add(
    ...(await tx
      .select(linkedColumns)
      .from(codeHostBranchItems)
      .innerJoin(workItems, eq(workItems.id, codeHostBranchItems.itemId))
      .where(eq(codeHostBranchItems.branchId, row.id))),
  );
  await tx.delete(codeHostBranches).where(eq(codeHostBranches.id, row.id));
}

/** Branches kept for a repository that GitHub no longer lists, after a full list (D5). */
export async function removeBranchesNotIn(
  tx: Transaction,
  repositoryId: string,
  names: readonly string[],
  changed: ChangedItems,
): Promise<void> {
  const gone = await tx
    .select({ name: codeHostBranches.name })
    .from(codeHostBranches)
    .where(
      and(
        eq(codeHostBranches.repositoryId, repositoryId),
        names.length > 0 ? notInArray(codeHostBranches.name, [...names]) : undefined,
      ),
    );
  for (const { name } of gone) await removeBranch(tx, repositoryId, name, changed);
}

/**
 * A pull request (D8): its links follow its current title and head branch, so a key taken out of the
 * title unlinks it. One that links to nothing here isn't kept. An older report than the one kept is
 * ignored, since GitHub may deliver out of order.
 */
export async function savePullRequest(
  tx: Transaction,
  organizationId: string,
  repositoryId: string,
  pull: DeliveredPullRequest,
  resolved: Map<string, LinkedItem>,
  changed: ChangedItems,
): Promise<void> {
  const items = itemsFor(resolved, pull.title, pull.headBranch);
  const [existing] = await tx
    .select({ id: codeHostPullRequests.id, updatedAt: codeHostPullRequests.githubUpdatedAt })
    .from(codeHostPullRequests)
    .where(and(eq(codeHostPullRequests.repositoryId, repositoryId), eq(codeHostPullRequests.number, pull.number)))
    .for("update");
  const updatedAt = new Date(pull.updatedAt);
  if (existing && existing.updatedAt.getTime() > updatedAt.getTime()) return;

  if (existing) {
    changed.add(
      ...(await tx
        .select(linkedColumns)
        .from(codeHostPullRequestItems)
        .innerJoin(workItems, eq(workItems.id, codeHostPullRequestItems.itemId))
        .where(eq(codeHostPullRequestItems.pullRequestId, existing.id))),
    );
  }
  if (items.length === 0) {
    if (existing) await tx.delete(codeHostPullRequests).where(eq(codeHostPullRequests.id, existing.id));
    return;
  }
  const values = {
    title: pull.title,
    state: pull.state,
    headBranch: pull.headBranch,
    baseBranch: pull.baseBranch,
    authorLogin: pull.authorLogin,
    htmlUrl: pull.htmlUrl,
    githubUpdatedAt: updatedAt,
  };
  let id = existing?.id;
  if (id) {
    await tx.update(codeHostPullRequests).set(values).where(eq(codeHostPullRequests.id, id));
    await tx
      .delete(codeHostPullRequestItems)
      .where(
        and(
          eq(codeHostPullRequestItems.pullRequestId, id),
          notInArray(codeHostPullRequestItems.itemId, items.map((item) => item.itemId)),
        ),
      );
  } else {
    [{ id }] = await tx
      .insert(codeHostPullRequests)
      .values({ organizationId, repositoryId, number: pull.number, ...values })
      .returning({ id: codeHostPullRequests.id });
  }
  await tx
    .insert(codeHostPullRequestItems)
    .values(items.map((item) => ({ organizationId, pullRequestId: id!, itemId: item.itemId })))
    .onConflictDoNothing();
  changed.add(...items);
}
