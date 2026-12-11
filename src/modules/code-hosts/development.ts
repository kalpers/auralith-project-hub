import { asc, count, desc, eq, sql } from "drizzle-orm";

import type { Database } from "@/db";
import {
  codeHostBranches,
  codeHostBranchItems,
  codeHostCommitItems,
  codeHostCommits,
  codeHostPullRequestItems,
  codeHostPullRequests,
  codeHostRepositories,
  codeHostRepositoryProjects,
} from "@/db/schema";
import { withTransaction } from "@/infrastructure/transactions/with-transaction";
import type { Actor } from "@/modules/permissions/authorize";
import { requireItemPermission } from "@/modules/permissions/item-access";
import { formatItemKey } from "@/modules/work-items/item-rules";

import {
  COMMITS_SHOWN,
  firstLine,
  MAX_COMMITS_SHOWN,
  safeGitHubLink,
  suggestedBranchName,
  type PullRequestState,
} from "./code-host-rules";

/**
 * An item's Development panel (Phase 23 D14, D15): its pull requests, branches and latest commits,
 * for anyone who can view the item. Hidden and missing items are both not found. GitHub's text is
 * returned as plain text and links only to GitHub's own web host (D12).
 */
export type ItemDevelopment = {
  /** Whether the item's project has a connected repository; the panel is hidden when it has none and nothing is linked. */
  connected: boolean;
  suggestedBranch: string;
  pullRequests: {
    id: string;
    repository: string;
    number: number;
    title: string;
    state: PullRequestState;
    headBranch: string;
    baseBranch: string;
    authorLogin: string | null;
    url: string | null;
    updatedAt: Date;
  }[];
  branches: { id: string; repository: string; name: string; url: string | null; updatedAt: Date }[];
  commits: {
    id: string;
    repository: string;
    shortSha: string;
    summary: string;
    authorName: string;
    authorLogin: string | null;
    url: string | null;
    committedAt: Date;
  }[];
  totalCommits: number;
  /** Commits asked for, so "Show more" can ask for more. */
  commitLimit: number;
};

export async function getItemDevelopment(
  database: Database,
  actor: Actor | null,
  input: { itemId: string; commits?: number; webUrl: string },
): Promise<ItemDevelopment> {
  const commitLimit = Math.min(Math.max(input.commits ?? COMMITS_SHOWN, COMMITS_SHOWN), MAX_COMMITS_SHOWN);
  return withTransaction(database, async (tx) => {
    const { item, project } = await requireItemPermission(tx, actor, { id: input.itemId }, "project.browse");
    const link = (value: string | null) => safeGitHubLink(value, input.webUrl);

    const [connection] = await tx
      .select({ repositoryId: codeHostRepositoryProjects.repositoryId })
      .from(codeHostRepositoryProjects)
      .where(eq(codeHostRepositoryProjects.projectId, project.id))
      .limit(1);

    const pullRequests = await tx
      .select({
        id: codeHostPullRequests.id,
        repository: codeHostRepositories.fullName,
        number: codeHostPullRequests.number,
        title: codeHostPullRequests.title,
        state: codeHostPullRequests.state,
        headBranch: codeHostPullRequests.headBranch,
        baseBranch: codeHostPullRequests.baseBranch,
        authorLogin: codeHostPullRequests.authorLogin,
        url: codeHostPullRequests.htmlUrl,
        updatedAt: codeHostPullRequests.githubUpdatedAt,
      })
      .from(codeHostPullRequestItems)
      .innerJoin(codeHostPullRequests, eq(codeHostPullRequests.id, codeHostPullRequestItems.pullRequestId))
      .innerJoin(codeHostRepositories, eq(codeHostRepositories.id, codeHostPullRequests.repositoryId))
      .where(eq(codeHostPullRequestItems.itemId, item.id))
      .orderBy(
        sql`case ${codeHostPullRequests.state} when 'open' then 0 when 'draft' then 1 when 'merged' then 2 else 3 end`,
        desc(codeHostPullRequests.githubUpdatedAt),
      )
      .limit(100);

    const branches = await tx
      .select({
        id: codeHostBranches.id,
        repository: codeHostRepositories.fullName,
        repositoryUrl: codeHostRepositories.htmlUrl,
        name: codeHostBranches.name,
        updatedAt: codeHostBranches.updatedAt,
      })
      .from(codeHostBranchItems)
      .innerJoin(codeHostBranches, eq(codeHostBranches.id, codeHostBranchItems.branchId))
      .innerJoin(codeHostRepositories, eq(codeHostRepositories.id, codeHostBranches.repositoryId))
      .where(eq(codeHostBranchItems.itemId, item.id))
      .orderBy(asc(codeHostRepositories.fullName), asc(codeHostBranches.name))
      .limit(100);

    const commits = await tx
      .select({
        id: codeHostCommits.id,
        repository: codeHostRepositories.fullName,
        sha: codeHostCommits.sha,
        message: codeHostCommits.message,
        authorName: codeHostCommits.authorName,
        authorLogin: codeHostCommits.authorLogin,
        url: codeHostCommits.htmlUrl,
        committedAt: codeHostCommits.committedAt,
      })
      .from(codeHostCommitItems)
      .innerJoin(codeHostCommits, eq(codeHostCommits.id, codeHostCommitItems.commitId))
      .innerJoin(codeHostRepositories, eq(codeHostRepositories.id, codeHostCommits.repositoryId))
      .where(eq(codeHostCommitItems.itemId, item.id))
      .orderBy(desc(codeHostCommits.committedAt), desc(codeHostCommits.id))
      .limit(commitLimit);
    const [total] = await tx
      .select({ count: count() })
      .from(codeHostCommitItems)
      .where(eq(codeHostCommitItems.itemId, item.id));

    return {
      connected: Boolean(connection),
      suggestedBranch: suggestedBranchName(formatItemKey(project.key, item.number), item.summary),
      pullRequests: pullRequests.map((pull) => ({ ...pull, url: link(pull.url) })),
      branches: branches.map(({ repositoryUrl, ...branch }) => ({
        ...branch,
        url: repositoryUrl && link(repositoryUrl) ? link(`${repositoryUrl}/tree/${branch.name.split("/").map(encodeURIComponent).join("/")}`) : null,
      })),
      commits: commits.map(({ sha, message, url, ...commit }) => ({
        ...commit,
        shortSha: sha.slice(0, 7),
        summary: firstLine(message),
        url: link(url),
      })),
      totalCommits: total?.count ?? 0,
      commitLimit,
    };
  });
}
