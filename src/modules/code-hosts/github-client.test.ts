import { createVerify, generateKeyPairSync } from "node:crypto";

import { beforeEach, describe, expect, it } from "vitest";

import { appToken, forgetGitHubTokens, GitHubClient, GitHubError } from "./github-client";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const settings = {
  appId: "12345",
  privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  webhookSecret: "a-webhook-secret-of-some-length",
  apiUrl: "https://api.github.test",
  webUrl: "https://github.test",
};

type Call = { url: string; method: string; authorization: string };

/** A fetch that answers from a table of addresses, recording each call. */
function fakeFetch(routes: Record<string, () => Response>) {
  const calls: Call[] = [];
  const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    calls.push({ url, method: init?.method ?? "GET", authorization: headers.get("authorization") ?? "" });
    const route = Object.entries(routes).find(([prefix]) => url.startsWith(prefix));
    return route ? route[1]() : new Response("{}", { status: 404 });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

const json = (body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json", ...headers } });

const tokenRoute = {
  "https://api.github.test/app/installations/7/access_tokens": () =>
    json({ token: "installation-token", expires_at: new Date(Date.now() + 3600_000).toISOString() }),
};

beforeEach(() => forgetGitHubTokens());

describe("appToken (D22)", () => {
  it("is a JWT signed with the App's key, issued by the App, good for under 10 minutes", () => {
    const now = Date.parse("2026-12-11T12:00:00Z");
    const [header, payload, signature] = appToken(settings, now).split(".");
    expect(JSON.parse(Buffer.from(header, "base64url").toString())).toEqual({ alg: "RS256", typ: "JWT" });
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString());
    expect(claims).toEqual({ iat: now / 1000 - 60, exp: now / 1000 + 540, iss: "12345" });
    const verified = createVerify("RSA-SHA256").update(`${header}.${payload}`).verify(publicKey, Buffer.from(signature, "base64url"));
    expect(verified).toBe(true);
  });
});

describe("GitHubClient", () => {
  it("gets an installation token with the App's token, and keeps it in memory", async () => {
    const { fetchImpl, calls } = fakeFetch({
      ...tokenRoute,
      "https://api.github.test/installation/repositories": () =>
        json({ repositories: [{ id: 1, full_name: "acme/web", default_branch: "main", html_url: null, private: true }] }),
    });
    const client = new GitHubClient(settings, fetchImpl);
    expect(await client.listRepositories(7)).toEqual([
      { id: 1, fullName: "acme/web", defaultBranch: "main", htmlUrl: null, private: true },
    ]);
    await client.listRepositories(7);
    const tokenCalls = calls.filter((call) => call.url.includes("access_tokens"));
    expect(tokenCalls).toHaveLength(1);
    expect(tokenCalls[0].method).toBe("POST");
    expect(tokenCalls[0].authorization).toMatch(/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/);
    expect(calls.filter((call) => call.url.includes("/installation/repositories")).map((call) => call.authorization)).toEqual([
      "Bearer installation-token",
      "Bearer installation-token",
    ]);
  });

  it("follows GitHub's next-page links", async () => {
    const page = (n: number) => [{ name: `branch-${n}`, commit: { sha: String(n).repeat(40) } }];
    const { fetchImpl } = fakeFetch({
      ...tokenRoute,
      "https://api.github.test/repos/acme/web/branches?page=2": () => json(page(2)),
      "https://api.github.test/repos/acme/web/branches": () =>
        json(page(1), { link: '<https://api.github.test/repos/acme/web/branches?page=2>; rel="next"' }),
    });
    const branches = await new GitHubClient(settings, fetchImpl).listBranches(7, "acme/web");
    expect(branches.map((branch) => branch.name)).toEqual(["branch-1", "branch-2"]);
  });

  it("never follows a next-page link off GitHub's API address", async () => {
    const { fetchImpl, calls } = fakeFetch({
      ...tokenRoute,
      "https://api.github.test/repos/acme/web/branches": () =>
        json([], { link: '<https://evil.example/steal>; rel="next"' }),
    });
    await expect(new GitHubClient(settings, fetchImpl).listBranches(7, "acme/web")).rejects.toThrow(GitHubError);
    expect(calls.some((call) => call.url.startsWith("https://evil.example"))).toBe(false);
  });

  it("turns refusals into codes, never response bodies", async () => {
    const answer = (status: number, headers: Record<string, string> = {}) =>
      fakeFetch({ ...tokenRoute, "https://api.github.test/repos": () => new Response("secret detail", { status, headers }) }).fetchImpl;
    const code = async (fetchImpl: typeof fetch) => {
      forgetGitHubTokens();
      try {
        await new GitHubClient(settings, fetchImpl).listBranches(7, "acme/web");
      } catch (error) {
        expect(String(error)).not.toContain("secret detail");
        return (error as GitHubError).code;
      }
    };
    expect(await code(answer(403, { "x-ratelimit-remaining": "0" }))).toBe("github_rate_limited");
    expect(await code(answer(429))).toBe("github_rate_limited");
    expect(await code(answer(403))).toBe("github_unauthorized");
    expect(await code(answer(404))).toBe("github_not_found");
    expect(await code(answer(502))).toBe("github_unavailable");
  });

  it("refuses repository names that aren't owner/name", async () => {
    const { fetchImpl, calls } = fakeFetch(tokenRoute);
    await expect(new GitHubClient(settings, fetchImpl).listBranches(7, "../../admin")).rejects.toThrow(GitHubError);
    expect(calls.some((call) => call.url.includes("admin"))).toBe(false);
  });

  it("keeps only the commits of a comparison that name a key", async () => {
    const restCommit = (sha: string, message: string) => ({
      sha,
      html_url: `https://github.test/acme/web/commit/${sha}`,
      commit: { message, author: { name: "Dev", email: "dev@example.com", date: "2026-12-10T08:00:00Z" } },
      author: { login: "dev" },
    });
    const { fetchImpl } = fakeFetch({
      ...tokenRoute,
      "https://api.github.test/repos/acme/web/compare/": () =>
        json({ commits: [restCommit("a".repeat(40), "WEB-1 one"), restCommit("b".repeat(40), "none")] }),
    });
    const commits = await new GitHubClient(settings, fetchImpl).compareCommits(7, "acme/web", "0".repeat(40), "c".repeat(40));
    expect(commits.map((commit) => commit.sha)).toEqual(["a".repeat(40)]);
    expect(JSON.stringify(commits)).not.toContain("example.com");
  });
});
