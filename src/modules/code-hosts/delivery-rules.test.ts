import { describe, expect, it } from "vitest";

import { deliveryDataSchema, keysOfDelivery, parseDelivery } from "./delivery-rules";

const repository = {
  id: 42,
  full_name: "acme/web",
  default_branch: "main",
  html_url: "https://github.com/acme/web",
  private: true,
  owner: { login: "acme", email: "owner@example.com" },
};
const installation = { id: 7 };
const sha = (digit: string) => digit.repeat(40);

const commit = (id: string, message: string) => ({
  id,
  message,
  timestamp: "2026-12-10T09:00:00+01:00",
  url: `https://github.com/acme/web/commit/${id}`,
  author: { name: "Dev One", email: "dev@example.com", username: "dev-one" },
  committer: { name: "Dev One", email: "dev@example.com" },
  added: ["secret.txt"],
});

describe("parseDelivery (D4, D11)", () => {
  it("keeps a push's branch and only the commits that name a key, without emails", () => {
    const data = parseDelivery("push", {
      ref: "refs/heads/WEB-1-login",
      before: sha("0"),
      after: sha("b"),
      deleted: false,
      commits: [commit(sha("a"), "WEB-1 add login\n\nmore"), commit(sha("c"), "tidy up")],
      repository,
      installation,
      pusher: { name: "dev", email: "dev@example.com" },
    });
    expect(data).toMatchObject({
      kind: "push",
      installationId: 7,
      branch: "WEB-1-login",
      headSha: sha("b"),
      truncated: false,
      repository: { id: 42, fullName: "acme/web", defaultBranch: "main", private: true },
    });
    expect(data?.kind === "push" && data.commits).toEqual([
      {
        sha: sha("a"),
        message: "WEB-1 add login\n\nmore",
        authorName: "Dev One",
        authorLogin: "dev-one",
        committedAt: "2026-12-10T08:00:00.000Z",
        htmlUrl: `https://github.com/acme/web/commit/${sha("a")}`,
      },
    ]);
    expect(JSON.stringify(data)).not.toContain("example.com");
    expect(JSON.stringify(data)).not.toContain("secret.txt");
    expect(deliveryDataSchema.parse(data)).toEqual(data);
  });

  it("marks a push with as many commits as GitHub ever lists as cut short (D24)", () => {
    const commits = Array.from({ length: 2048 }, (_, index) => commit(index.toString(16).padStart(40, "0"), "x"));
    const data = parseDelivery("push", { ref: "refs/heads/main", before: sha("0"), after: sha("b"), commits, repository, installation });
    expect(data).toMatchObject({ kind: "push", truncated: true, commits: [] });
  });

  it("knows a deleted branch, and leaves out tags", () => {
    expect(
      parseDelivery("push", { ref: "refs/heads/WEB-1", before: sha("b"), after: sha("0"), deleted: true, commits: [], repository, installation }),
    ).toMatchObject({ kind: "push", deleted: true, headSha: null });
    expect(parseDelivery("push", { ref: "refs/tags/v1", before: sha("0"), after: sha("b"), commits: [], repository, installation })).toBeNull();
    expect(parseDelivery("create", { ref: "v1", ref_type: "tag", repository, installation })).toBeNull();
    expect(parseDelivery("delete", { ref: "WEB-2", ref_type: "branch", repository, installation })).toMatchObject({
      kind: "branch-deleted",
      branch: "WEB-2",
    });
  });

  it("keeps a pull request's title, state, branches and author login", () => {
    const data = parseDelivery("pull_request", {
      action: "closed",
      pull_request: {
        number: 5,
        title: "WEB-3 Sign in",
        body: "Secret plans",
        state: "closed",
        merged: true,
        draft: false,
        html_url: "https://github.com/acme/web/pull/5",
        updated_at: "2026-12-10T10:00:00Z",
        head: { ref: "feature/web-4", sha: sha("d") },
        base: { ref: "main" },
        user: { login: "dev-one", email: "dev@example.com" },
      },
      repository,
      installation,
    });
    expect(data).toEqual({
      kind: "pull-request",
      installationId: 7,
      repository: { id: 42, fullName: "acme/web", defaultBranch: "main", htmlUrl: "https://github.com/acme/web", private: true },
      pullRequest: {
        number: 5,
        title: "WEB-3 Sign in",
        state: "merged",
        headBranch: "feature/web-4",
        baseBranch: "main",
        authorLogin: "dev-one",
        htmlUrl: "https://github.com/acme/web/pull/5",
        updatedAt: "2026-12-10T10:00:00.000Z",
      },
    });
    expect(keysOfDelivery(data!)).toEqual(["WEB-3", "WEB-4"]);
  });

  it("reads installation events", () => {
    expect(
      parseDelivery("installation", {
        action: "created",
        installation: { id: 7, account: { login: "acme", type: "Organization" } },
        repositories: [{ id: 42, full_name: "acme/web", private: true }],
      }),
    ).toEqual({
      kind: "installation",
      installationId: 7,
      action: "created",
      account: { login: "acme", type: "Organization" },
      repositories: [{ id: 42, fullName: "acme/web", private: true }],
    });
    expect(
      parseDelivery("installation_repositories", {
        installation,
        repositories_added: [],
        repositories_removed: [{ id: 42, full_name: "acme/web", private: true }],
      }),
    ).toMatchObject({ kind: "installation-repositories", removed: [{ id: 42 }] });
    expect(parseDelivery("repository", { action: "renamed", repository, installation })).toMatchObject({
      kind: "repository",
      action: "renamed",
    });
  });

  it("ignores events it doesn't use, and throws for bodies GitHub wouldn't send", () => {
    expect(parseDelivery("issues", { action: "opened" })).toBeNull();
    expect(() => parseDelivery("push", { ref: "refs/heads/main" })).toThrow();
    expect(() => parseDelivery("pull_request", { pull_request: {}, repository, installation })).toThrow();
  });

  it("counts each commit's keys and the branch for a push", () => {
    const data = parseDelivery("push", {
      ref: "refs/heads/ops-9",
      before: sha("0"),
      after: sha("b"),
      commits: [commit(sha("a"), "WEB-1 and WEB-2"), commit(sha("c"), "WEB-2 again")],
      repository,
      installation,
    });
    expect(keysOfDelivery(data!)).toEqual(["OPS-9", "WEB-1", "WEB-2"]);
  });
});
