import { createSign } from "node:crypto";

import { z } from "zod";

import type { GitHubSettings } from "@/config/runtime";
import { assertNotInTransaction } from "@/infrastructure/transactions/with-transaction";

import { MAX_PUSH_COMMITS } from "./code-host-rules";
import { commitFrom, gitHubPullRequestSchema, pullRequestFrom, type DeliveredCommit, type DeliveredPullRequest } from "./delivery-rules";

/**
 * The few GitHub REST calls the integration makes (Phase 23 D22), with plain `fetch`. Every call is
 * made outside a transaction, times out after 10 seconds, and reports GitHub's refusals as
 * GitHubError. The App's token and installation tokens live only in memory and are never logged.
 */

const TIMEOUT_MS = 10_000;
const PAGE_SIZE = 100;
const MAX_PAGES = 200;

export type GitHubErrorCode = "github_unauthorized" | "github_not_found" | "github_rate_limited" | "github_unavailable";

/** A GitHub refusal or failure. Holds a code only, never a response body. */
export class GitHubError extends Error {
  constructor(readonly code: GitHubErrorCode) {
    super(code);
    this.name = "GitHubError";
  }
}

type Fetch = typeof fetch;

const base64url = (value: string | Buffer) => Buffer.from(value).toString("base64url");

/** The App's own token (a JWT signed with its private key), good for 9 minutes. */
export function appToken(settings: Pick<GitHubSettings, "appId" | "privateKey">, nowMs = Date.now()): string {
  const now = Math.floor(nowMs / 1000);
  // A minute back, for clocks that differ a little (GitHub's advice).
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = base64url(JSON.stringify({ iat: now - 60, exp: now + 540, iss: settings.appId }));
  const signature = createSign("RSA-SHA256").update(`${header}.${payload}`).sign(settings.privateKey);
  return `${header}.${payload}.${base64url(signature)}`;
}

type CachedToken = { token: string; expiresAt: number };
// Stored on globalThis so dev-server reloads share one cache. Tokens only, by installation.
const store = globalThis as typeof globalThis & { auralithGitHubTokens?: Map<string, CachedToken> };
const tokenCache = () => (store.auralithGitHubTokens ??= new Map());

/** Forgets every installation token, for tests. */
export function forgetGitHubTokens(): void {
  tokenCache().clear();
}

const installationSchema = z.object({
  id: z.number().int().positive(),
  account: z.object({ login: z.string(), type: z.string().default("Organization") }).nullable(),
  suspended_at: z.string().nullish(),
});
export type GitHubInstallation = { id: number; login: string; type: string; suspended: boolean };

const repositorySchema = z.object({
  id: z.number().int().positive(),
  full_name: z.string().min(1),
  default_branch: z.string().nullish(),
  html_url: z.string().nullish(),
  private: z.boolean().default(true),
});
export type GitHubRepository = { id: number; fullName: string; defaultBranch: string | null; htmlUrl: string | null; private: boolean };

const restCommitSchema = z.object({
  sha: z.string(),
  html_url: z.string().nullish(),
  commit: z.object({
    message: z.string().default(""),
    author: z.object({ name: z.string().nullish(), date: z.string().nullish() }).nullish(),
    committer: z.object({ date: z.string().nullish() }).nullish(),
  }),
  author: z.object({ login: z.string() }).nullish(),
});

function commitOf(value: z.infer<typeof restCommitSchema>): DeliveredCommit | null {
  return commitFrom({
    sha: value.sha,
    message: value.commit.message,
    authorName: value.commit.author?.name,
    authorLogin: value.author?.login,
    committedAt: value.commit.author?.date ?? value.commit.committer?.date ?? "",
    htmlUrl: value.html_url,
  });
}

/** `owner/name` as a path, each part encoded. */
function repoPath(fullName: string): string {
  const parts = fullName.split("/");
  if (parts.length !== 2 || parts.some((part) => !/^[A-Za-z0-9._-]{1,100}$/.test(part))) {
    throw new GitHubError("github_not_found");
  }
  return parts.map(encodeURIComponent).join("/");
}

function nextLink(header: string | null): string | null {
  if (!header) return null;
  for (const part of header.split(",")) {
    const match = /<([^>]+)>\s*;\s*rel="next"/.exec(part);
    if (match) return match[1];
  }
  return null;
}

export class GitHubClient {
  constructor(
    private readonly settings: GitHubSettings,
    private readonly fetchImpl: Fetch = fetch,
    private readonly now: () => number = Date.now,
  ) {}

  /** One request. `path` is under the API address, or a full address GitHub gave for the next page. */
  private async request(
    path: string,
    options: { token: string; method?: "GET" | "POST"; signal?: AbortSignal },
  ): Promise<{ body: unknown; next: string | null }> {
    assertNotInTransaction();
    const address = path.startsWith("http") ? path : `${this.settings.apiUrl}${path}`;
    // Only ever GitHub's own API address, even for a "next" link.
    if (!address.startsWith(`${this.settings.apiUrl}/`)) throw new GitHubError("github_unavailable");
    const signals = [AbortSignal.timeout(TIMEOUT_MS), ...(options.signal ? [options.signal] : [])];
    let response: Response;
    try {
      response = await this.fetchImpl(address, {
        method: options.method ?? "GET",
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${options.token}`,
          "User-Agent": "Auralith-Project-Hub",
          "X-GitHub-Api-Version": "2022-11-28",
        },
        redirect: "error",
        signal: AbortSignal.any(signals),
      });
    } catch {
      throw new GitHubError("github_unavailable");
    }
    if (!response.ok) {
      await response.body?.cancel();
      const limited =
        response.status === 429 ||
        (response.status === 403 &&
          (response.headers.get("x-ratelimit-remaining") === "0" || response.headers.has("retry-after")));
      if (limited) throw new GitHubError("github_rate_limited");
      if (response.status === 401 || response.status === 403) throw new GitHubError("github_unauthorized");
      if (response.status === 404 || response.status === 410 || response.status === 422) {
        throw new GitHubError("github_not_found");
      }
      throw new GitHubError("github_unavailable");
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new GitHubError("github_unavailable");
    }
    return { body, next: nextLink(response.headers.get("link")) };
  }

  /** An installation's token, from memory while it has five minutes left. */
  private async installationToken(installationId: number, signal?: AbortSignal): Promise<string> {
    const cacheKey = `${this.settings.apiUrl}\u0000${this.settings.appId}\u0000${installationId}`;
    const cached = tokenCache().get(cacheKey);
    if (cached && cached.expiresAt - this.now() > 5 * 60_000) return cached.token;
    const { body } = await this.request(`/app/installations/${installationId}/access_tokens`, {
      token: appToken(this.settings, this.now()),
      method: "POST",
      signal,
    });
    const parsed = z.object({ token: z.string().min(1), expires_at: z.string() }).safeParse(body);
    if (!parsed.success) throw new GitHubError("github_unavailable");
    const expiresAt = Date.parse(parsed.data.expires_at);
    tokenCache().set(cacheKey, {
      token: parsed.data.token,
      expiresAt: Number.isNaN(expiresAt) ? this.now() + 30 * 60_000 : expiresAt,
    });
    return parsed.data.token;
  }

  /** Every page of a list, read until `keepGoing` says stop, up to MAX_PAGES. */
  private async pages<T>(
    path: string,
    token: string,
    read: (body: unknown) => T[],
    options: { signal?: AbortSignal; keepGoing?: (page: T[]) => boolean; max?: number } = {},
  ): Promise<T[]> {
    const all: T[] = [];
    let address: string | null = path;
    for (let page = 0; address && page < MAX_PAGES; page += 1) {
      const { body, next } = await this.request(address, { token, signal: options.signal });
      const rows = read(body);
      all.push(...rows);
      if (options.max !== undefined && all.length >= options.max) return all.slice(0, options.max);
      if (options.keepGoing && !options.keepGoing(rows)) break;
      address = next;
    }
    return all;
  }

  /** Where the App is installed (D25, "Refresh from GitHub"). */
  async listInstallations(signal?: AbortSignal): Promise<GitHubInstallation[]> {
    const token = appToken(this.settings, this.now());
    const rows = await this.pages(`/app/installations?per_page=${PAGE_SIZE}`, token, (body) =>
      z.array(installationSchema).parse(body),
    { signal });
    return rows.map((row) => ({
      id: row.id,
      login: row.account?.login ?? String(row.id),
      type: row.account?.type ?? "Organization",
      suspended: Boolean(row.suspended_at),
    }));
  }

  /** The repositories one installation lets the App read. */
  async listRepositories(installationId: number, signal?: AbortSignal): Promise<GitHubRepository[]> {
    const token = await this.installationToken(installationId, signal);
    const rows = await this.pages(
      `/installation/repositories?per_page=${PAGE_SIZE}`,
      token,
      (body) => z.object({ repositories: z.array(repositorySchema) }).parse(body).repositories,
      { signal },
    );
    return rows.map((row) => ({
      id: row.id,
      fullName: row.full_name,
      defaultBranch: row.default_branch ?? null,
      htmlUrl: row.html_url ?? null,
      private: row.private,
    }));
  }

  /** A repository's branches and their head commits, up to 5,000. */
  async listBranches(installationId: number, fullName: string, signal?: AbortSignal) {
    const token = await this.installationToken(installationId, signal);
    return this.pages(
      `/repos/${repoPath(fullName)}/branches?per_page=${PAGE_SIZE}`,
      token,
      (body) => z.array(z.object({ name: z.string(), commit: z.object({ sha: z.string() }) })).parse(body),
      { signal, max: 5000 },
    );
  }

  /** Pull requests updated since a time, newest first (D5). */
  async listPullRequests(installationId: number, fullName: string, since: Date, signal?: AbortSignal): Promise<DeliveredPullRequest[]> {
    const token = await this.installationToken(installationId, signal);
    const rows = await this.pages(
      `/repos/${repoPath(fullName)}/pulls?state=all&sort=updated&direction=desc&per_page=${PAGE_SIZE}`,
      token,
      (body) => z.array(gitHubPullRequestSchema).parse(body),
      { signal, keepGoing: (page) => page.every((row) => Date.parse(row.updated_at) >= since.getTime()), max: 5000 },
    );
    return rows.filter((row) => Date.parse(row.updated_at) >= since.getTime()).map(pullRequestFrom);
  }

  /** Commits on a branch since a time that name a key (D5), up to MAX_PUSH_COMMITS read. */
  async listCommits(installationId: number, fullName: string, branch: string, since: Date, signal?: AbortSignal): Promise<DeliveredCommit[]> {
    const token = await this.installationToken(installationId, signal);
    const query = new URLSearchParams({ sha: branch, since: since.toISOString(), per_page: String(PAGE_SIZE) });
    const rows = await this.pages(
      `/repos/${repoPath(fullName)}/commits?${query.toString()}`,
      token,
      (body) => z.array(restCommitSchema).parse(body),
      { signal, max: MAX_PUSH_COMMITS },
    );
    return rows.map(commitOf).filter((commit): commit is DeliveredCommit => commit !== null);
  }

  /** The commits between two others, for a push GitHub cut short (D24), up to MAX_PUSH_COMMITS. */
  async compareCommits(installationId: number, fullName: string, before: string, after: string, signal?: AbortSignal): Promise<DeliveredCommit[]> {
    if (!/^[0-9a-f]{40}$/.test(before) || !/^[0-9a-f]{40}$/.test(after)) return [];
    const token = await this.installationToken(installationId, signal);
    const rows = await this.pages(
      `/repos/${repoPath(fullName)}/compare/${before}...${after}?per_page=${PAGE_SIZE}`,
      token,
      (body) => z.object({ commits: z.array(restCommitSchema) }).parse(body).commits,
      { signal, max: MAX_PUSH_COMMITS },
    );
    return rows.map(commitOf).filter((commit): commit is DeliveredCommit => commit !== null);
  }
}
