import { z } from "zod";

import {
  branchOfRef,
  clip,
  findKeys,
  MAX_BRANCH,
  MAX_COMMIT_MESSAGE,
  MAX_LOGIN,
  MAX_PERSON_NAME,
  MAX_REPOSITORY_NAME,
  MAX_TITLE,
  MAX_URL,
  pullRequestState,
  PULL_REQUEST_STATES,
  WEBHOOK_COMMIT_LIMIT,
} from "./code-host-rules";

/**
 * What a GitHub webhook body is reduced to before it is stored (Phase 23 D4, D11): the fields the
 * integration uses, cut to their limits. Email addresses, code and diffs are never kept. Commits
 * that name no key are dropped here, since nothing would link to them.
 */

const id = z.number().int().positive();
const text = (max: number) => z.string().transform((value) => clip(value, max));
const sha = z.string().regex(/^[0-9a-f]{40}$/);

const repositorySchema = z.object({
  id,
  fullName: z.string().min(1).max(MAX_REPOSITORY_NAME),
  defaultBranch: z.string().max(MAX_BRANCH).nullable(),
  htmlUrl: z.string().max(MAX_URL).nullable(),
  private: z.boolean(),
});
export type DeliveredRepository = z.infer<typeof repositorySchema>;

const commitSchema = z.object({
  sha,
  message: z.string().max(MAX_COMMIT_MESSAGE),
  authorName: z.string().max(MAX_PERSON_NAME),
  authorLogin: z.string().max(MAX_LOGIN).nullable(),
  committedAt: z.iso.datetime({ offset: true }),
  htmlUrl: z.string().max(MAX_URL).nullable(),
});
export type DeliveredCommit = z.infer<typeof commitSchema>;

const pullRequestSchema = z.object({
  number: id,
  title: z.string().max(MAX_TITLE),
  state: z.enum(PULL_REQUEST_STATES),
  headBranch: z.string().max(MAX_BRANCH),
  baseBranch: z.string().max(MAX_BRANCH),
  authorLogin: z.string().max(MAX_LOGIN).nullable(),
  htmlUrl: z.string().max(MAX_URL).nullable(),
  updatedAt: z.iso.datetime({ offset: true }),
});
export type DeliveredPullRequest = z.infer<typeof pullRequestSchema>;

const repositoryRefSchema = z.object({ id, fullName: z.string().min(1).max(MAX_REPOSITORY_NAME), private: z.boolean() });
export type RepositoryRef = z.infer<typeof repositoryRefSchema>;

/** What is stored for each delivery, and what the processing step reads back. */
export const deliveryDataSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("push"),
    installationId: id,
    repository: repositorySchema,
    branch: z.string().max(MAX_BRANCH),
    deleted: z.boolean(),
    headSha: sha.nullable(),
    before: z.string().max(40),
    commits: z.array(commitSchema).max(WEBHOOK_COMMIT_LIMIT),
    /** GitHub listed as many commits as it ever does, so some may be missing (D24). */
    truncated: z.boolean(),
  }),
  z.strictObject({
    kind: z.enum(["branch-created", "branch-deleted"]),
    installationId: id,
    repository: repositorySchema,
    branch: z.string().max(MAX_BRANCH),
  }),
  z.strictObject({
    kind: z.literal("pull-request"),
    installationId: id,
    repository: repositorySchema,
    pullRequest: pullRequestSchema,
  }),
  z.strictObject({
    kind: z.literal("installation"),
    installationId: id,
    action: z.enum(["created", "deleted", "suspend", "unsuspend", "other"]),
    account: z.strictObject({ login: z.string().max(MAX_LOGIN), type: z.string().max(40) }),
    repositories: z.array(repositoryRefSchema).max(10_000),
  }),
  z.strictObject({
    kind: z.literal("installation-repositories"),
    installationId: id,
    added: z.array(repositoryRefSchema).max(10_000),
    removed: z.array(repositoryRefSchema).max(10_000),
  }),
  z.strictObject({
    kind: z.literal("repository"),
    installationId: id,
    action: z.enum(["renamed", "transferred", "deleted", "other"]),
    repository: repositorySchema,
  }),
]);
export type DeliveryData = z.infer<typeof deliveryDataSchema>;

// GitHub's own shapes, read loosely: unknown fields are dropped, and only what is used is checked.
const gitHubRepository = z.object({
  id,
  full_name: text(MAX_REPOSITORY_NAME).pipe(z.string().min(1)),
  default_branch: z.string().max(MAX_BRANCH).nullish(),
  html_url: z.string().nullish(),
  private: z.boolean().default(false),
});
const gitHubRepositoryRef = z.object({
  id,
  full_name: text(MAX_REPOSITORY_NAME).pipe(z.string().min(1)),
  private: z.boolean().default(false),
});
const installation = z.object({ id });
const gitHubUser = z.object({ login: z.string() }).nullish();

const gitHubCommit = z.object({
  id: z.string(),
  message: z.string().default(""),
  timestamp: z.string(),
  url: z.string().nullish(),
  author: z.object({ name: z.string().nullish(), username: z.string().nullish() }).nullish(),
});

const gitHubPullRequest = z.object({
  number: id,
  title: z.string().default(""),
  state: z.string(),
  draft: z.boolean().nullish(),
  merged: z.boolean().nullish(),
  merged_at: z.string().nullish(),
  html_url: z.string().nullish(),
  updated_at: z.string(),
  head: z.object({ ref: z.string() }),
  base: z.object({ ref: z.string() }),
  user: gitHubUser,
});

function repository(value: z.infer<typeof gitHubRepository>): DeliveredRepository {
  return {
    id: value.id,
    fullName: value.full_name,
    defaultBranch: value.default_branch ?? null,
    htmlUrl: value.html_url && value.html_url.length <= MAX_URL ? value.html_url : null,
    private: value.private,
  };
}

const repositoryRef = (value: z.infer<typeof gitHubRepositoryRef>): RepositoryRef => ({
  id: value.id,
  fullName: value.full_name,
  private: value.private,
});

const login = (value: string | null | undefined) => (value ? clip(value, MAX_LOGIN) || null : null);
const url = (value: string | null | undefined) => (value && value.length <= MAX_URL ? value : null);

/** A commit as kept, from GitHub's webhook or REST shape, or null when it names no key. */
export function commitFrom(value: {
  sha: string;
  message: string;
  authorName: string | null | undefined;
  authorLogin: string | null | undefined;
  committedAt: string;
  htmlUrl: string | null | undefined;
}): DeliveredCommit | null {
  const message = clip(value.message, MAX_COMMIT_MESSAGE);
  if (findKeys(message).length === 0) return null;
  const committedAt = new Date(value.committedAt);
  if (!/^[0-9a-f]{40}$/.test(value.sha) || Number.isNaN(committedAt.getTime())) return null;
  return {
    sha: value.sha,
    message,
    authorName: clip(value.authorName ?? "", MAX_PERSON_NAME) || "Unknown",
    authorLogin: login(value.authorLogin),
    committedAt: committedAt.toISOString(),
    htmlUrl: url(value.htmlUrl),
  };
}

/** A pull request as kept, from GitHub's webhook or REST shape. */
export function pullRequestFrom(value: z.infer<typeof gitHubPullRequest>): DeliveredPullRequest {
  return {
    number: value.number,
    title: clip(value.title, MAX_TITLE),
    state: pullRequestState({ state: value.state, draft: value.draft, merged: value.merged, mergedAt: value.merged_at }),
    headBranch: clip(value.head.ref, MAX_BRANCH),
    baseBranch: clip(value.base.ref, MAX_BRANCH),
    authorLogin: login(value.user?.login),
    htmlUrl: url(value.html_url),
    updatedAt: new Date(value.updated_at).toISOString(),
  };
}

export const gitHubPullRequestSchema = gitHubPullRequest;

/** The events the App subscribes to (D2), plus GitHub's own `ping`. */
export const SUBSCRIBED_EVENTS = [
  "push",
  "create",
  "delete",
  "pull_request",
  "installation",
  "installation_repositories",
  "repository",
] as const;

/**
 * A webhook body reduced to what is kept, or null when there is nothing to do with it (a tag, an
 * event or action the integration doesn't use). Throws a ZodError for a body that isn't what GitHub
 * sends.
 */
export function parseDelivery(event: string, body: unknown): DeliveryData | null {
  switch (event) {
    case "push": {
      const push = z
        .object({
          ref: z.string(),
          before: z.string(),
          after: z.string(),
          deleted: z.boolean().default(false),
          commits: z.array(gitHubCommit).default([]),
          repository: gitHubRepository,
          installation,
        })
        .parse(body);
      const branch = branchOfRef(push.ref);
      if (branch === null) return null;
      const commits = push.commits
        .map((commit) =>
          commitFrom({
            sha: commit.id,
            message: commit.message,
            authorName: commit.author?.name,
            authorLogin: commit.author?.username,
            committedAt: commit.timestamp,
            htmlUrl: commit.url,
          }),
        )
        .filter((commit): commit is DeliveredCommit => commit !== null);
      return {
        kind: "push",
        installationId: push.installation.id,
        repository: repository(push.repository),
        branch: clip(branch, MAX_BRANCH),
        deleted: push.deleted,
        headSha: push.deleted || !/^[0-9a-f]{40}$/.test(push.after) ? null : push.after,
        before: push.before.slice(0, 40),
        commits,
        truncated: push.commits.length >= WEBHOOK_COMMIT_LIMIT,
      };
    }
    case "create":
    case "delete": {
      const ref = z
        .object({ ref: z.string(), ref_type: z.string(), repository: gitHubRepository, installation })
        .parse(body);
      const branch = branchOfRef(ref.ref, ref.ref_type);
      if (branch === null) return null;
      return {
        kind: event === "create" ? "branch-created" : "branch-deleted",
        installationId: ref.installation.id,
        repository: repository(ref.repository),
        branch: clip(branch, MAX_BRANCH),
      };
    }
    case "pull_request": {
      const pull = z
        .object({ pull_request: gitHubPullRequest, repository: gitHubRepository, installation })
        .parse(body);
      return {
        kind: "pull-request",
        installationId: pull.installation.id,
        repository: repository(pull.repository),
        pullRequest: pullRequestFrom(pull.pull_request),
      };
    }
    case "installation": {
      const value = z
        .object({
          action: z.string(),
          installation: z.object({
            id,
            account: z.object({ login: z.string(), type: z.string().default("Organization") }),
          }),
          repositories: z.array(gitHubRepositoryRef).nullish(),
        })
        .parse(body);
      const actions = ["created", "deleted", "suspend", "unsuspend"] as const;
      const action = (actions as readonly string[]).includes(value.action)
        ? (value.action as (typeof actions)[number])
        : "other";
      return {
        kind: "installation",
        installationId: value.installation.id,
        action,
        account: { login: clip(value.installation.account.login, MAX_LOGIN), type: clip(value.installation.account.type, 40) },
        repositories: (value.repositories ?? []).map(repositoryRef),
      };
    }
    case "installation_repositories": {
      const value = z
        .object({
          installation,
          repositories_added: z.array(gitHubRepositoryRef).default([]),
          repositories_removed: z.array(gitHubRepositoryRef).default([]),
        })
        .parse(body);
      return {
        kind: "installation-repositories",
        installationId: value.installation.id,
        added: value.repositories_added.map(repositoryRef),
        removed: value.repositories_removed.map(repositoryRef),
      };
    }
    case "repository": {
      const value = z.object({ action: z.string(), repository: gitHubRepository, installation }).parse(body);
      const actions = ["renamed", "transferred", "deleted"] as const;
      const action = (actions as readonly string[]).includes(value.action)
        ? (value.action as (typeof actions)[number])
        : "other";
      return {
        kind: "repository",
        installationId: value.installation.id,
        action,
        repository: repository(value.repository),
      };
    }
    default:
      return null;
  }
}

/** Every item key a delivery names, for linking (D8). Commits each count on their own. */
export function keysOfDelivery(data: DeliveryData): string[] {
  const keys = new Set<string>();
  const add = (...texts: string[]) => {
    for (const found of findKeys(...texts)) keys.add(found.key);
  };
  switch (data.kind) {
    case "push":
      if (!data.deleted) add(data.branch);
      for (const commit of data.commits) add(commit.message);
      break;
    case "branch-created":
      add(data.branch);
      break;
    case "pull-request":
      add(data.pullRequest.title, data.pullRequest.headBranch);
      break;
    default:
      break;
  }
  return [...keys];
}
