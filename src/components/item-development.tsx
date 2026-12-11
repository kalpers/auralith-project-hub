import { GitBranch, GitCommitHorizontal, GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";

import type { ItemDevelopment as Development } from "@/modules/code-hosts/development";
import type { PullRequestState } from "@/modules/code-hosts/code-host-rules";

import { CopyBranchName } from "./copy-branch-name";
import { DateText } from "./dates";
import { Badge, List, Notice, Section } from "./fields";

const STATES: Record<PullRequestState, { label: string; kind: "info" | "neutral" | "success" | "danger"; icon: typeof GitPullRequest }> = {
  open: { label: "Open", kind: "info", icon: GitPullRequest },
  draft: { label: "Draft", kind: "neutral", icon: GitPullRequestDraft },
  merged: { label: "Merged", kind: "success", icon: GitMerge },
  closed: { label: "Closed", kind: "danger", icon: GitPullRequestClosed },
};

/** Text that links out to GitHub when it has a checked address (D12), plain text otherwise. */
function OnGitHub({ url, children }: { url: string | null; children: ReactNode }) {
  if (!url) return <>{children}</>;
  return (
    <a href={url} target="_blank" rel="noopener noreferrer" className="text-link">
      {children}
      <span className="sr-only"> (opens GitHub in a new tab)</span>
    </a>
  );
}

/**
 * An item's GitHub activity (Phase 23 D15, D16): pull requests, branches and the latest commits, with
 * a branch name to copy. GitHub's text is shown as plain text. Hidden when the project has no
 * connected repository and nothing is linked.
 */
export function ItemDevelopment({
  development,
  enabled,
  showMoreHref,
}: {
  development: Development;
  /** Whether the GitHub integration is on (D27). */
  enabled: boolean;
  /** The item's address with `commits=COUNT`, for "Show more". */
  showMoreHref: string;
}) {
  const { pullRequests, branches, commits, totalCommits } = development;
  const nothing = pullRequests.length === 0 && branches.length === 0 && totalCommits === 0;
  if (!development.connected && nothing) return null;

  return (
    <Section title="Development">
      {!enabled && <Notice kind="warning">The GitHub connection is off, so this may be out of date.</Notice>}
      {nothing && (
        <p className="mb-3 text-sm text-muted">
          Nothing in GitHub names this item yet. Put its key in a branch name, a commit message or a pull request
          title to link them here.
        </p>
      )}

      {pullRequests.length > 0 && (
        <>
          <h3 className="mt-4 mb-2 font-semibold">Pull requests</h3>
          <List label="Pull requests">
            {pullRequests.map((pull) => {
              const state = STATES[pull.state];
              const Icon = state.icon;
              return (
                <li key={pull.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
                  <Icon aria-hidden size={16} className="text-muted" />
                  <Badge kind={state.kind}>{state.label}</Badge>
                  <span className="min-w-0 flex-1 break-words">
                    <OnGitHub url={pull.url}>
                      {pull.repository}#{pull.number}
                    </OnGitHub>{" "}
                    {pull.title}
                  </span>
                  <span className="text-muted">
                    {pull.headBranch} into {pull.baseBranch}
                    {pull.authorLogin && <> by {pull.authorLogin}</>}, updated <DateText value={pull.updatedAt} />
                  </span>
                </li>
              );
            })}
          </List>
        </>
      )}

      {branches.length > 0 && (
        <>
          <h3 className="mt-4 mb-2 font-semibold">Branches</h3>
          <List label="Branches">
            {branches.map((branch) => (
              <li key={branch.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
                <GitBranch aria-hidden size={16} className="text-muted" />
                <span className="min-w-0 flex-1 break-all">
                  <OnGitHub url={branch.url}>{branch.name}</OnGitHub>
                </span>
                <span className="text-muted">{branch.repository}</span>
              </li>
            ))}
          </List>
        </>
      )}

      {totalCommits > 0 && (
        <>
          <h3 className="mt-4 mb-2 font-semibold">Commits</h3>
          <List label="Commits">
            {commits.map((commit) => (
              <li key={commit.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
                <GitCommitHorizontal aria-hidden size={16} className="text-muted" />
                <code className="text-xs">
                  <OnGitHub url={commit.url}>{commit.shortSha}</OnGitHub>
                </code>
                <span className="min-w-0 flex-1 break-words">{commit.summary}</span>
                <span className="text-muted">
                  {commit.authorLogin ?? commit.authorName}, <DateText value={commit.committedAt} /> in {commit.repository}
                </span>
              </li>
            ))}
          </List>
          {totalCommits > commits.length && (
            <p className="mt-2 text-sm">
              Showing {commits.length} of {totalCommits}.{" "}
              <Link
                href={showMoreHref.replace("COUNT", String(development.commitLimit + 100))}
                className="text-link"
                scroll={false}
              >
                Show more
              </Link>
            </p>
          )}
        </>
      )}

      {development.connected && (
        <div className="mt-4">
          <p className="mb-1 text-sm text-muted">Start a branch for this item:</p>
          <CopyBranchName name={development.suggestedBranch} />
        </div>
      )}
    </Section>
  );
}
