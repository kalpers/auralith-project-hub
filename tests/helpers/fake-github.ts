import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * A stand-in for GitHub's REST API (Phase 23 D30), so tests never call the real GitHub. It answers
 * the few calls the integration makes from what a test puts in `state`, and records each request.
 * Browser tests set its state over HTTP with `PUT /_fake/state`.
 */

export type FakeCommit = { sha: string; message: string; author: string; login: string | null; date: string };
export type FakePull = {
  number: number;
  title: string;
  state: "open" | "closed";
  merged?: boolean;
  draft?: boolean;
  head: string;
  base: string;
  login: string;
  updatedAt: string;
};
export type FakeRepository = {
  id: number;
  fullName: string;
  defaultBranch: string;
  private: boolean;
  branches: { name: string; sha: string }[];
  pulls: FakePull[];
  /** Newest first, as GitHub lists them. */
  commits: FakeCommit[];
};
export type FakeState = {
  installations: { id: number; login: string; suspended?: boolean; repositories: FakeRepository[] }[];
  /** When set, every API call answers with this status. */
  failWith?: number;
};

export type FakeGitHub = {
  url: string;
  state: FakeState;
  requests: { method: string; path: string; authorization: string | undefined }[];
  close: () => Promise<void>;
};

const json = (body: unknown) => JSON.stringify(body);

function restCommit(repository: FakeRepository, commit: FakeCommit, webUrl: string) {
  return {
    sha: commit.sha,
    html_url: `${webUrl}/${repository.fullName}/commit/${commit.sha}`,
    commit: { message: commit.message, author: { name: commit.author, email: "someone@example.com", date: commit.date } },
    author: commit.login ? { login: commit.login } : null,
  };
}

async function body(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

/** Starts the fake on a port (0 for any free one). `webUrl` is what its links point at. */
export async function startFakeGitHub(
  options: { port?: number; host?: string; webUrl?: string; state?: FakeState } = {},
): Promise<FakeGitHub> {
  const webUrl = options.webUrl ?? "https://github.com";
  const fake: Omit<FakeGitHub, "url" | "close"> = { state: options.state ?? { installations: [] }, requests: [] };
  const repositoryNamed = (fullName: string) =>
    fake.state.installations.flatMap((installation) => installation.repositories).find((repo) => repo.fullName === fullName);
  const installationOfToken = (authorization: string | undefined) => {
    const match = /^Bearer token-(\d+)$/.exec(authorization ?? "");
    return match ? fake.state.installations.find((installation) => installation.id === Number(match[1])) : undefined;
  };

  const server: Server = createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://fake");
    const send = (status: number, payload: unknown, headers: Record<string, string> = {}) => {
      response.writeHead(status, { "content-type": "application/json", ...headers });
      response.end(json(payload));
    };
    if (url.pathname === "/_fake/state" && request.method === "PUT") {
      fake.state = JSON.parse(await body(request)) as FakeState;
      fake.requests.length = 0;
      send(200, { ok: true });
      return;
    }
    if (url.pathname === "/_fake/requests") {
      send(200, fake.requests);
      return;
    }
    fake.requests.push({ method: request.method ?? "GET", path: `${url.pathname}${url.search}`, authorization: request.headers.authorization });
    if (fake.state.failWith) return send(fake.state.failWith, { message: "failing on purpose" });
    if (!request.headers.authorization?.startsWith("Bearer ")) return send(401, { message: "Requires authentication" });

    let match: RegExpExecArray | null;
    if ((match = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(url.pathname)) && request.method === "POST") {
      const installation = fake.state.installations.find((entry) => entry.id === Number(match![1]));
      if (!installation) return send(404, { message: "Not Found" });
      return send(201, { token: `token-${installation.id}`, expires_at: new Date(Date.now() + 3600_000).toISOString() });
    }
    if (url.pathname === "/app/installations") {
      return send(
        200,
        fake.state.installations.map((installation) => ({
          id: installation.id,
          account: { login: installation.login, type: "Organization" },
          suspended_at: installation.suspended ? new Date().toISOString() : null,
        })),
      );
    }
    const installation = installationOfToken(request.headers.authorization);
    if (!installation) return send(401, { message: "Bad credentials" });
    if (url.pathname === "/installation/repositories") {
      return send(200, {
        total_count: installation.repositories.length,
        repositories: installation.repositories.map((repo) => ({
          id: repo.id,
          full_name: repo.fullName,
          default_branch: repo.defaultBranch,
          html_url: `${webUrl}/${repo.fullName}`,
          private: repo.private,
        })),
      });
    }
    if (!(match = /^\/repos\/([^/]+\/[^/]+)\/(branches|pulls|commits|compare\/.+)$/.exec(url.pathname))) {
      return send(404, { message: "Not Found" });
    }
    const repository = repositoryNamed(decodeURIComponent(match[1]));
    if (!repository || !installation.repositories.includes(repository)) return send(404, { message: "Not Found" });
    const what = match[2];
    if (what === "branches") {
      return send(200, repository.branches.map((branch) => ({ name: branch.name, commit: { sha: branch.sha } })));
    }
    if (what === "pulls") {
      return send(
        200,
        [...repository.pulls]
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
          .map((pull) => ({
            number: pull.number,
            title: pull.title,
            state: pull.state,
            draft: pull.draft ?? false,
            merged_at: pull.merged ? pull.updatedAt : null,
            html_url: `${webUrl}/${repository.fullName}/pull/${pull.number}`,
            updated_at: pull.updatedAt,
            head: { ref: pull.head },
            base: { ref: pull.base },
            user: { login: pull.login },
          })),
      );
    }
    if (what === "commits") {
      const since = Date.parse(url.searchParams.get("since") ?? "1970-01-01");
      return send(
        200,
        repository.commits.filter((commit) => Date.parse(commit.date) >= since).map((commit) => restCommit(repository, commit, webUrl)),
      );
    }
    // compare/<base>...<head>: every commit listed, for the tests' purposes.
    return send(200, { commits: repository.commits.map((commit) => restCommit(repository, commit, webUrl)) });
  });

  await new Promise<void>((resolve) => server.listen(options.port ?? 0, options.host ?? "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return Object.assign(fake as FakeGitHub, {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  });
}
