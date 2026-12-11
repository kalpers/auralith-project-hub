import { and, eq, isNull, notInArray, sql } from "drizzle-orm";

import type { Database } from "@/db";
import { codeHostInstallations, codeHostRepositories } from "@/db/schema";
import { withTransaction, type Transaction } from "@/infrastructure/transactions/with-transaction";

import { CATCH_UP_DAYS, findKeys } from "./code-host-rules";
import type { DeliveredCommit, DeliveredPullRequest } from "./delivery-rules";
import type { GitHubClient, GitHubRepository } from "./github-client";
import {
  ChangedItems,
  isConnected,
  removeBranchesNotIn,
  resolveKeys,
  saveBranch,
  saveCommits,
  saveInstallation,
  savePullRequest,
  saveRepository,
} from "./linking";

/**
 * Reading GitHub again (Phase 23 D5): a connected repository's recent history, and the App's
 * installations. GitHub is read first, outside any transaction; what it said is then written in
 * batches, each its own transaction.
 */

const BATCH = 200;

/**
 * Catches a repository up: all branches, pull requests updated in the last 90 days, and commits on
 * the default branch from the last 90 days (D5). Does nothing for a repository that is unavailable
 * or no longer connected.
 */
export async function syncRepository(
  database: Database,
  client: GitHubClient,
  repositoryId: string,
  signal?: AbortSignal,
  now = new Date(),
): Promise<void> {
  const [repository] = await database
    .select({
      organizationId: codeHostRepositories.organizationId,
      fullName: codeHostRepositories.fullName,
      defaultBranch: codeHostRepositories.defaultBranch,
      available: codeHostRepositories.available,
      githubInstallationId: codeHostInstallations.githubInstallationId,
    })
    .from(codeHostRepositories)
    .innerJoin(codeHostInstallations, eq(codeHostInstallations.id, codeHostRepositories.installationId))
    .where(eq(codeHostRepositories.id, repositoryId));
  if (!repository?.available) return;
  if (!(await withTransaction(database, (tx) => isConnected(tx, repositoryId)))) return;

  const since = new Date(now.getTime() - CATCH_UP_DAYS * 24 * 60 * 60 * 1000);
  const installation = repository.githubInstallationId;
  const branches = await client.listBranches(installation, repository.fullName, signal);
  const pulls = await client.listPullRequests(installation, repository.fullName, since, signal);
  const commits = repository.defaultBranch
    ? await client.listCommits(installation, repository.fullName, repository.defaultBranch, since, signal)
    : [];

  const { organizationId } = repository;
  type Resolved = Awaited<ReturnType<typeof resolveKeys>>;
  /** One batch: resolve its keys and write it, in its own transaction, then tell open screens. */
  const write = (keys: string[], work: (tx: Transaction, resolved: Resolved, changed: ChangedItems) => Promise<void>) =>
    withTransaction(database, async (tx) => {
      if (!(await isConnected(tx, repositoryId))) return;
      const resolved = await resolveKeys(tx, organizationId, repositoryId, keys);
      const changed = new ChangedItems();
      await work(tx, resolved, changed);
      await changed.announce(tx);
    });
  const keysOf = (...texts: string[]) => [...new Set(texts.flatMap((text) => findKeys(text).map((found) => found.key)))];

  // A full list (under 5,000) also removes branches GitHub no longer has.
  if (branches.length < 5000) {
    await write([], (tx, _resolved, changed) =>
      removeBranchesNotIn(tx, repositoryId, branches.map((branch) => branch.name), changed),
    );
  }
  const named = branches.filter((branch) => findKeys(branch.name).length > 0);
  for (let start = 0; start < named.length; start += BATCH) {
    const batch = named.slice(start, start + BATCH);
    await write(keysOf(...batch.map((branch) => branch.name)), async (tx, resolved, changed) => {
      for (const branch of batch) {
        const headSha = /^[0-9a-f]{40}$/.test(branch.commit.sha) ? branch.commit.sha : null;
        await saveBranch(tx, organizationId, repositoryId, { name: branch.name, headSha }, resolved, changed);
      }
    });
  }
  for (let start = 0; start < pulls.length; start += BATCH) {
    const batch: DeliveredPullRequest[] = pulls.slice(start, start + BATCH);
    await write(keysOf(...batch.flatMap((pull) => [pull.title, pull.headBranch])), async (tx, resolved, changed) => {
      for (const pull of batch) await savePullRequest(tx, organizationId, repositoryId, pull, resolved, changed);
    });
  }
  for (let start = 0; start < commits.length; start += BATCH) {
    const batch: DeliveredCommit[] = commits.slice(start, start + BATCH);
    await write(keysOf(...batch.map((commit) => commit.message)), async (tx, resolved, changed) => {
      await saveCommits(tx, organizationId, repositoryId, batch, resolved, changed);
    });
  }

  await database
    .update(codeHostRepositories)
    .set({ lastSyncedAt: sql`now()` })
    .where(eq(codeHostRepositories.id, repositoryId));
}

/**
 * Reads where the App is installed and what each installation can read (D25). Installations GitHub
 * no longer lists are marked removed, and repositories no longer listed are marked unavailable.
 */
export async function refreshInstallations(
  database: Database,
  client: GitHubClient,
  organizationId: string,
  signal?: AbortSignal,
): Promise<void> {
  const installations = await client.listInstallations(signal);
  const repositories = new Map<number, GitHubRepository[]>();
  for (const installation of installations) {
    if (installation.suspended) continue;
    repositories.set(installation.id, await client.listRepositories(installation.id, signal));
  }

  await withTransaction(database, async (tx) => {
    const seen: string[] = [];
    for (const installation of installations) {
      const installationId = await saveInstallation(tx, organizationId, {
        githubInstallationId: installation.id,
        login: installation.login,
        type: installation.type,
        suspended: installation.suspended,
      });
      seen.push(installationId);
      const listed = repositories.get(installation.id);
      if (!listed) continue;
      for (const repository of listed) await saveRepository(tx, organizationId, installationId, repository);
      await tx
        .update(codeHostRepositories)
        .set({ available: false, updatedAt: sql`now()` })
        .where(
          and(
            eq(codeHostRepositories.installationId, installationId),
            listed.length > 0
              ? notInArray(codeHostRepositories.githubRepositoryId, listed.map((repository) => repository.id))
              : undefined,
          ),
        );
    }
    const gone = await tx
      .update(codeHostInstallations)
      .set({ removedAt: sql`now()`, updatedAt: sql`now()` })
      .where(
        and(
          eq(codeHostInstallations.organizationId, organizationId),
          isNull(codeHostInstallations.removedAt),
          seen.length > 0 ? notInArray(codeHostInstallations.id, seen) : undefined,
        ),
      )
      .returning({ id: codeHostInstallations.id });
    for (const { id } of gone) {
      await tx
        .update(codeHostRepositories)
        .set({ available: false, updatedAt: sql`now()` })
        .where(eq(codeHostRepositories.installationId, id));
    }
  });
}
