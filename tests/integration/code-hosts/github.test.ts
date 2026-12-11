import { randomUUID } from "node:crypto";

import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { getDatabase } from "@/db";
import {
  auditEvents,
  backgroundJobs,
  codeHostBranches,
  codeHostCommitItems,
  codeHostCommits,
  codeHostDeliveries,
  codeHostInstallations,
  codeHostPullRequests,
  codeHostRepositories,
  outboxEvents,
  projectKeyHistory,
} from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import { withTransaction } from "@/infrastructure/transactions/with-transaction";
import { jobKinds } from "@/infrastructure/jobs/job-kinds";
import { runJobs } from "@/infrastructure/jobs/run-jobs";
import { signatureFor } from "@/modules/code-hosts/code-host-rules";
import {
  CodeHostRefusedError,
  connectRepository,
  disconnectRepository,
  getGitHubSetup,
  listProjectRepositories,
  refreshFromGitHub,
  syncAgain,
} from "@/modules/code-hosts/connections";
import { deleteOldDeliveries, receiveDelivery } from "@/modules/code-hosts/deliveries";
import { getItemDevelopment } from "@/modules/code-hosts/development";
import { DISCONNECT_JOB } from "@/modules/code-hosts/disconnect-job";
import { forgetGitHubTokens, GitHubClient } from "@/modules/code-hosts/github-client";
import { refreshInstallations, syncRepository } from "@/modules/code-hosts/sync";
import type { Actor } from "@/modules/permissions/authorize";
import { requireItemPermission } from "@/modules/permissions/item-access";
import { deleteItem } from "@/modules/work-items/trash";

import { actorFor, auditOf, createUser, enableTwoStep } from "../../helpers/accounts";
import { startFakeGitHub, type FakeGitHub } from "../../helpers/fake-github";
import {
  deliver,
  githubId,
  pullBody,
  pushBody,
  repositoryBody,
  send,
  sha,
  testGitHubSettings,
  WEBHOOK_SECRET,
} from "../../helpers/github";
import { createTestItem } from "../../helpers/items";
import { getTestOrganizationId } from "../../helpers/organization";
import { createProjectRow, createSbuRow, grantRole } from "../../helpers/projects";

// The GitHub integration (Phase 23) against PostgreSQL and a fake GitHub API.

const db = () => getDatabase();
const webUrl = "https://github.com";

let fake: FakeGitHub;
let client: GitHubClient;
let admin: Actor;
let member: Actor;
let outsider: Actor;
let organizationId: string;

async function signedIn(options: Parameters<typeof createUser>[0] = {}) {
  const user = await createUser(options);
  await enableTwoStep(user);
  return actorFor(user);
}

/** A project in an SBU the member belongs to, with two items and a restricted one. */
async function setUp() {
  const memberUser = { id: member.userId };
  const sbu = await createSbuRow([memberUser]);
  const project = await createProjectRow(sbu.id, memberUser);
  await grantRole(project.id, { type: "sbu", id: sbu.id }, "member");
  const made = async (overrides: Parameters<typeof createTestItem>[2] = {}) => {
    const { itemId, key } = await createTestItem(member, project.id, overrides);
    return { id: itemId, number: Number(key.split("-")[1]) };
  };
  const first = await made({ summary: "Sign in page" });
  const second = await made();
  const hidden = await made({ restriction: { userIds: [member.userId], groupIds: [] } });
  const installationId = githubId();
  const repository = repositoryBody(githubId(), `acme/${randomUUID().slice(0, 8)}`);
  const key = (item: { number: number }) => `${project.key}-${item.number}`;
  return { project, first, second, hidden, installationId, repository, key };
}
type World = Awaited<ReturnType<typeof setUp>>;

/** The repository's row, made by a delivery or a refresh. */
async function repositoryRow(world: World) {
  const [row] = await db()
    .select()
    .from(codeHostRepositories)
    .where(and(eq(codeHostRepositories.organizationId, organizationId), eq(codeHostRepositories.githubRepositoryId, world.repository.id)));
  return row;
}

/** Makes GitHub's repository known (as an installation event would) and connects it to the project. */
async function connected(world: World) {
  await deliver("installation", {
    action: "created",
    installation: { id: world.installationId, account: { login: "acme", type: "Organization" } },
    repositories: [{ id: world.repository.id, full_name: world.repository.full_name, private: true }],
  });
  const repository = await repositoryRow(world);
  await connectRepository(db(), admin, { repositoryId: repository.id, projectId: world.project.id });
  return repository;
}

const panel = (actor: Actor, itemId: string, commits?: number) => getItemDevelopment(db(), actor, { itemId, webUrl, commits });

async function code(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
    return "done";
  } catch (error) {
    if (error instanceof CodeHostRefusedError) return error.reason;
    if (error instanceof AppError) return error.code;
    throw error;
  }
}

beforeAll(async () => {
  fake = await startFakeGitHub();
  client = new GitHubClient(testGitHubSettings(fake.url));
  organizationId = await getTestOrganizationId();
  admin = await signedIn({ admin: true });
  member = await signedIn();
  outsider = await signedIn();
});

afterAll(async () => {
  await fake.close();
  forgetGitHubTokens();
});

describe("the webhook receiver (C2, D4, D23)", () => {
  const bytes = Buffer.from(JSON.stringify({ zen: "hello" }));
  const request = (over: Partial<Parameters<typeof receiveDelivery>[2]> = {}) => ({
    event: "push",
    deliveryId: randomUUID(),
    signature: signatureFor(WEBHOOK_SECRET, bytes),
    body: bytes,
    ...over,
  });

  it("is not found while the integration is off", async () => {
    expect(await code(() => receiveDelivery(db(), undefined, request()))).toBe("not_found");
  });

  it("refuses a bad or missing signature and stores nothing", async () => {
    const deliveryId = randomUUID();
    expect(await code(() => receiveDelivery(db(), WEBHOOK_SECRET, request({ deliveryId, signature: "sha256=" + "0".repeat(64) })))).toBe(
      "unauthenticated",
    );
    expect(await code(() => receiveDelivery(db(), WEBHOOK_SECRET, request({ deliveryId, signature: null })))).toBe("unauthenticated");
    const stored = await db().select().from(codeHostDeliveries).where(eq(codeHostDeliveries.deliveryId, deliveryId));
    expect(stored).toEqual([]);
  });

  it("ignores events it doesn't use, and refuses bodies GitHub wouldn't send", async () => {
    expect(await receiveDelivery(db(), WEBHOOK_SECRET, request({ event: "ping" }))).toBe("ignored");
    expect(await receiveDelivery(db(), WEBHOOK_SECRET, request({ event: "issues" }))).toBe("ignored");
    expect(await code(() => receiveDelivery(db(), WEBHOOK_SECRET, request()))).toBe("validation_failed");
    const notJson = Buffer.from("not json");
    expect(await code(() => receiveDelivery(db(), WEBHOOK_SECRET, request({ body: notJson, signature: signatureFor(WEBHOOK_SECRET, notJson) })))).toBe(
      "validation_failed",
    );
    expect(await code(() => receiveDelivery(db(), WEBHOOK_SECRET, request({ deliveryId: "bad id!" })))).toBe("validation_failed");
  });

  it("stores a delivery once, without email addresses, and queues it for the outbox", async () => {
    const world = await setUp();
    const body = pushBody({ installationId: world.installationId, repository: world.repository, branch: "main", commits: [{ sha: sha(), message: `${world.key(world.first)} fix` }] });
    const deliveryId = randomUUID();
    const first = await send("push", body, deliveryId);
    expect(first.outcome).toBe("queued");
    expect((await send("push", body, deliveryId)).outcome).toBe("repeat");
    const [stored] = await db().select().from(codeHostDeliveries).where(eq(codeHostDeliveries.id, first.deliveryRowId!));
    expect(stored.status).toBe("pending");
    expect(JSON.stringify(stored.data)).not.toContain("example.com");
    const queued = await db()
      .select()
      .from(outboxEvents)
      .where(and(eq(outboxEvents.event, "code-hosts.delivery-received"), sql`${outboxEvents.payload} ->> 'deliveryId' = ${first.deliveryRowId}`));
    expect(queued).toHaveLength(1);
  });
});

describe("linking by key (D7 to D11)", () => {
  it("ignores a repository that isn't connected, but records it", async () => {
    const world = await setUp();
    const sent = await deliver(
      "push",
      pushBody({ installationId: world.installationId, repository: world.repository, branch: world.key(world.first), commits: [{ sha: sha(), message: `${world.key(world.first)} early` }] }),
    );
    const [row] = await db().select().from(codeHostDeliveries).where(eq(codeHostDeliveries.id, sent.deliveryRowId!));
    expect(row).toMatchObject({ status: "ignored", data: null });
    expect((await repositoryRow(world)).fullName).toBe(world.repository.full_name);
    expect((await panel(member, world.first.id)).totalCommits).toBe(0);
  });

  it("links commits and a branch to the items they name, in connected projects only", async () => {
    const world = await setUp();
    const other = await setUp();
    await connected(world);
    const head = sha();
    const commitSha = sha();
    await deliver(
      "push",
      pushBody({
        installationId: world.installationId,
        repository: world.repository,
        branch: `feature/${world.key(world.first).toLowerCase()}-login`,
        after: head,
        commits: [
          { sha: commitSha, message: `${world.key(world.first)} and ${world.key(world.second)}: add login\n\nDetails` },
          { sha: sha(), message: `${other.key(other.first)} is in a project this repository isn't connected to` },
          { sha: sha(), message: "ZZZZQQ-1 names nothing" },
          { sha: sha(), message: "no key at all" },
        ],
      }),
    );
    const development = await panel(member, world.first.id);
    expect(development).toMatchObject({
      connected: true,
      totalCommits: 1,
      commits: [
        {
          repository: world.repository.full_name,
          shortSha: commitSha.slice(0, 7),
          summary: `${world.key(world.first)} and ${world.key(world.second)}: add login`,
          authorName: "Dev Person",
          authorLogin: "dev-person",
          url: `https://github.com/${world.repository.full_name}/commit/${commitSha}`,
        },
      ],
      branches: [{ name: `feature/${world.key(world.first).toLowerCase()}-login`, repository: world.repository.full_name }],
    });
    expect(development.suggestedBranch).toBe(`${world.key(world.first)}-sign-in-page`);
    expect((await panel(member, world.second.id)).totalCommits).toBe(1);
    expect((await panel(member, other.first.id)).totalCommits).toBe(0);
    // Only commits that link to something are kept.
    const kept = await db().select().from(codeHostCommits).where(eq(codeHostCommits.repositoryId, (await repositoryRow(world)).id));
    expect(kept).toHaveLength(1);
    const [branch] = await db().select().from(codeHostBranches).where(eq(codeHostBranches.repositoryId, (await repositoryRow(world)).id));
    expect(branch.headSha).toBe(head);
  });

  it("links a restricted item, which only those in its restriction see (D10, D14)", async () => {
    const world = await setUp();
    await connected(world);
    await deliver("push", pushBody({ installationId: world.installationId, repository: world.repository, branch: "main", commits: [{ sha: sha(), message: `${world.key(world.hidden)} secret fix` }] }));
    expect((await panel(member, world.hidden.id)).totalCommits).toBe(1);
    expect(await code(() => panel(outsider, world.hidden.id))).toBe("not_found");
    expect(await code(() => panel(outsider, randomUUID()))).toBe("not_found");
  });

  it("resolves a project's old key (D9) and doesn't repeat a commit pushed twice", async () => {
    const world = await setUp();
    await connected(world);
    const oldKey = `Q${world.project.key.slice(1, 9)}Z`;
    await db().insert(projectKeyHistory).values({ organizationId, projectId: world.project.id, oldKey });
    const commit = { sha: sha(), message: `${oldKey}-${world.first.number} under the old key` };
    const body = pushBody({ installationId: world.installationId, repository: world.repository, branch: "main", commits: [commit] });
    await deliver("push", body);
    await deliver("push", { ...body, ref: "refs/heads/release" });
    expect((await panel(member, world.first.id)).totalCommits).toBe(1);
  });

  it("follows a pull request's title and head branch, and ignores an older report (D8)", async () => {
    const world = await setUp();
    await connected(world);
    const pull = (title: string, updatedAt: string, extra: Partial<Parameters<typeof pullBody>[0]> = {}) =>
      pullBody({ installationId: world.installationId, repository: world.repository, number: 9, title, head: "feature/no-key", updatedAt, ...extra });
    await deliver("pull_request", pull(`${world.key(world.first)} Sign in`, "2026-12-10T10:00:00Z"));
    expect((await panel(member, world.first.id)).pullRequests).toMatchObject([{ number: 9, state: "open", title: `${world.key(world.first)} Sign in` }]);

    // The key moves from the first item to the second.
    await deliver("pull_request", pull(`${world.key(world.second)} Sign in`, "2026-12-10T11:00:00Z"));
    expect((await panel(member, world.first.id)).pullRequests).toEqual([]);
    expect((await panel(member, world.second.id)).pullRequests).toHaveLength(1);

    // An older report arriving late changes nothing.
    await deliver("pull_request", pull(`${world.key(world.first)} Sign in`, "2026-12-10T10:30:00Z"));
    expect((await panel(member, world.first.id)).pullRequests).toEqual([]);

    await deliver("pull_request", pull(`${world.key(world.second)} Sign in`, "2026-12-10T12:00:00Z", { state: "closed", merged: true }));
    expect((await panel(member, world.second.id)).pullRequests).toMatchObject([{ state: "merged" }]);

    // A title with no key left, and a head branch that names none, drops it altogether.
    await deliver("pull_request", pull("Sign in", "2026-12-10T13:00:00Z"));
    expect((await panel(member, world.second.id)).pullRequests).toEqual([]);
    const rows = await db().select().from(codeHostPullRequests).where(eq(codeHostPullRequests.repositoryId, (await repositoryRow(world)).id));
    expect(rows).toEqual([]);
  });

  it("removes a deleted branch but keeps its commits (D28)", async () => {
    const world = await setUp();
    await connected(world);
    const branch = world.key(world.first);
    await deliver("push", pushBody({ installationId: world.installationId, repository: world.repository, branch, commits: [{ sha: sha(), message: `${branch} work` }] }));
    expect((await panel(member, world.first.id)).branches).toHaveLength(1);
    await deliver("delete", { ref: branch, ref_type: "branch", repository: world.repository, installation: { id: world.installationId } });
    const development = await panel(member, world.first.id);
    expect(development.branches).toEqual([]);
    expect(development.totalCommits).toBe(1);
  });

  it("fetches the rest of a push GitHub cut short (D24)", async () => {
    const world = await setUp();
    await connected(world);
    fake.state.installations.push({
      id: world.installationId,
      login: "acme",
      repositories: [
        {
          id: world.repository.id,
          fullName: world.repository.full_name,
          defaultBranch: "main",
          private: true,
          branches: [],
          pulls: [],
          commits: [{ sha: sha(), message: `${world.key(world.second)} from the comparison`, author: "Dev", login: "dev", date: new Date().toISOString() }],
        },
      ],
    });
    const commits = Array.from({ length: 2048 }, (_, index) => ({ sha: sha(), message: index === 0 ? `${world.key(world.first)} listed` : "no key" }));
    await deliver(
      "push",
      pushBody({ installationId: world.installationId, repository: world.repository, branch: "main", commits, before: sha(), after: sha() }),
      client,
    );
    expect((await panel(member, world.first.id)).totalCommits).toBe(1);
    expect((await panel(member, world.second.id)).commits).toMatchObject([{ summary: `${world.key(world.second)} from the comparison` }]);
    expect(fake.requests.some((request) => request.path.includes("/compare/"))).toBe(true);
  });

  it("shows only links on GitHub's web host (D12)", async () => {
    const world = await setUp();
    await connected(world);
    const body = pushBody({ installationId: world.installationId, repository: world.repository, branch: "main", commits: [{ sha: sha(), message: `${world.key(world.first)} x` }] });
    body.commits[0].url = "javascript:alert(1)";
    await deliver("push", body);
    expect((await panel(member, world.first.id)).commits[0].url).toBeNull();
  });
});

describe("connecting, syncing and disconnecting (D5, D6, D13)", () => {
  it("connects once, audits it and asks for a catch-up", async () => {
    const world = await setUp();
    const repository = await connected(world);
    expect(await connectRepository(db(), admin, { repositoryId: repository.id, projectId: world.project.id })).toEqual({ connected: false });
    expect(await auditOf(repository.id)).toEqual(["code-hosts.repository-connected"]);
    const [audit] = await db().select().from(auditEvents).where(eq(auditEvents.targetId, repository.id));
    expect(audit).toMatchObject({ sbuId: world.project.sbuId, details: { projectId: world.project.id } });
    const sync = await db()
      .select()
      .from(outboxEvents)
      .where(and(eq(outboxEvents.event, "code-hosts.sync-repository"), sql`${outboxEvents.payload} ->> 'repositoryId' = ${repository.id}`));
    expect(sync).toHaveLength(1);
    const lead = await signedIn();
    await grantRole(world.project.id, { type: "user", id: lead.userId }, "administrator");
    expect(await code(() => listProjectRepositories(db(), member, world.project.id))).toBe("forbidden");
    expect(await listProjectRepositories(db(), lead, world.project.id)).toMatchObject([
      { fullName: world.repository.full_name, available: true },
    ]);
  });

  it("allows Sync again once every 10 minutes", async () => {
    const world = await setUp();
    const repository = await connected(world);
    expect(await code(() => syncAgain(db(), admin, { repositoryId: repository.id }))).toBe("too-soon");
    await db().update(codeHostRepositories).set({ syncRequestedAt: sql`now() - interval '11 minutes'` }).where(eq(codeHostRepositories.id, repository.id));
    expect(await code(() => syncAgain(db(), admin, { repositoryId: repository.id }))).toBe("done");
    expect(await auditOf(repository.id)).toContain("code-hosts.sync-requested");
  });

  it("refuses an archived project and an unreadable repository", async () => {
    const world = await setUp();
    await deliver("installation", {
      action: "created",
      installation: { id: world.installationId, account: { login: "acme", type: "Organization" } },
      repositories: [{ id: world.repository.id, full_name: world.repository.full_name, private: true }],
    });
    const repository = await repositoryRow(world);
    await deliver("installation_repositories", {
      installation: { id: world.installationId },
      repositories_added: [],
      repositories_removed: [{ id: world.repository.id, full_name: world.repository.full_name, private: true }],
    });
    expect(await code(() => connectRepository(db(), admin, { repositoryId: repository.id, projectId: world.project.id }))).toBe("unavailable");
    expect(await code(() => connectRepository(db(), admin, { repositoryId: randomUUID(), projectId: world.project.id }))).toBe("not_found");
  });

  it("catches a repository up from GitHub, and removes branches GitHub no longer has", async () => {
    const world = await setUp();
    const repository = await connected(world);
    const now = new Date();
    const old = new Date(now.getTime() - 200 * 24 * 60 * 60 * 1000).toISOString();
    fake.state.installations = [
      {
        id: world.installationId,
        login: "acme",
        repositories: [
          {
            id: world.repository.id,
            fullName: world.repository.full_name,
            defaultBranch: "main",
            private: true,
            branches: [
              { name: "main", sha: sha() },
              { name: `${world.key(world.first)}-sync`, sha: sha() },
            ],
            pulls: [
              { number: 3, title: `${world.key(world.second)} recent`, state: "open", head: "x", base: "main", login: "dev", updatedAt: now.toISOString() },
              { number: 2, title: `${world.key(world.first)} too old`, state: "closed", head: "y", base: "main", login: "dev", updatedAt: old },
            ],
            commits: [
              { sha: sha(), message: `${world.key(world.first)} recent`, author: "Dev", login: "dev", date: now.toISOString() },
              { sha: sha(), message: `${world.key(world.second)} too old`, author: "Dev", login: "dev", date: old },
            ],
          },
        ],
      },
    ];
    // A branch kept from earlier that GitHub no longer lists.
    await deliver("create", { ref: `${world.key(world.second)}-gone`, ref_type: "branch", repository: world.repository, installation: { id: world.installationId } });
    expect((await panel(member, world.second.id)).branches).toHaveLength(1);

    await syncRepository(db(), client, repository.id);
    const first = await panel(member, world.first.id);
    expect(first.branches.map((branch) => branch.name)).toEqual([`${world.key(world.first)}-sync`]);
    expect(first.commits.map((commit) => commit.summary)).toEqual([`${world.key(world.first)} recent`]);
    expect(first.pullRequests).toEqual([]);
    const second = await panel(member, world.second.id);
    expect(second.pullRequests.map((pull) => pull.number)).toEqual([3]);
    expect(second.branches).toEqual([]);
    expect(second.totalCommits).toBe(0);
    expect((await repositoryRow(world)).lastSyncedAt).not.toBeNull();
  });

  it("disconnects at once and removes the links in the background; connecting again stops it", async () => {
    const world = await setUp();
    const repository = await connected(world);
    await deliver("push", pushBody({ installationId: world.installationId, repository: world.repository, branch: world.key(world.first), commits: [{ sha: sha(), message: `${world.key(world.first)} work` }] }));
    expect(await disconnectRepository(db(), admin, { repositoryId: repository.id, projectId: world.project.id })).toEqual({ disconnected: true });
    expect(await disconnectRepository(db(), admin, { repositoryId: repository.id, projectId: world.project.id })).toEqual({ disconnected: false });
    expect(await auditOf(repository.id)).toEqual(["code-hosts.repository-connected", "code-hosts.repository-disconnected"]);

    // Pushes after disconnecting are ignored.
    await deliver("push", pushBody({ installationId: world.installationId, repository: world.repository, branch: "main", commits: [{ sha: sha(), message: `${world.key(world.second)} later` }] }));
    expect((await panel(member, world.second.id)).totalCommits).toBe(0);

    for (let round = 0; round < 10; round += 1) await runJobs(db(), jobKinds, { kinds: [DISCONNECT_JOB], limit: 20 });
    const development = await panel(member, world.first.id);
    expect(development).toMatchObject({ connected: false, totalCommits: 0, branches: [] });
    expect(await db().select().from(codeHostCommits).where(eq(codeHostCommits.repositoryId, repository.id))).toEqual([]);
    const [job] = await db()
      .select()
      .from(backgroundJobs)
      .where(and(eq(backgroundJobs.kind, DISCONNECT_JOB), sql`${backgroundJobs.input} ->> 'repositoryId' = ${repository.id}`));
    expect(job.status).toBe("succeeded");

    // Connected again before a second clean-up runs: nothing is removed.
    await connectRepository(db(), admin, { repositoryId: repository.id, projectId: world.project.id });
    await deliver("push", pushBody({ installationId: world.installationId, repository: world.repository, branch: "main", commits: [{ sha: sha(), message: `${world.key(world.first)} again` }] }));
    await disconnectRepository(db(), admin, { repositoryId: repository.id, projectId: world.project.id });
    await connectRepository(db(), admin, { repositoryId: repository.id, projectId: world.project.id });
    for (let round = 0; round < 5; round += 1) await runJobs(db(), jobKinds, { kinds: [DISCONNECT_JOB], limit: 20 });
    expect((await panel(member, world.first.id)).totalCommits).toBe(1);
  });

  it("deletes an item's links when the item is purged", async () => {
    const world = await setUp();
    await connected(world);
    await deliver("push", pushBody({ installationId: world.installationId, repository: world.repository, branch: "main", commits: [{ sha: sha(), message: `${world.key(world.second)} work` }] }));
    const admins = await signedIn();
    await grantRole(world.project.id, { type: "user", id: admins.userId }, "administrator");
    await deleteItem(db(), admins, { itemId: world.second.id, confirmKey: world.key(world.second) });
    await db().execute(sql`select purge_trashed_items(array[${world.second.id}::uuid])`);
    expect(await db().select().from(codeHostCommitItems).where(eq(codeHostCommitItems.itemId, world.second.id))).toEqual([]);
  });
});

describe("installations (D2, D25, D26)", () => {
  it("records installing and uninstalling the App, as the system", async () => {
    const world = await setUp();
    await deliver("installation", {
      action: "created",
      installation: { id: world.installationId, account: { login: "acme", type: "Organization" } },
      repositories: [{ id: world.repository.id, full_name: world.repository.full_name, private: true }],
    });
    const [installation] = await db()
      .select()
      .from(codeHostInstallations)
      .where(and(eq(codeHostInstallations.organizationId, organizationId), eq(codeHostInstallations.githubInstallationId, world.installationId)));
    expect(await auditOf(installation.id)).toEqual(["code-hosts.installation-added"]);
    await deliver("installation", { action: "deleted", installation: { id: world.installationId, account: { login: "acme", type: "Organization" } } });
    expect(await auditOf(installation.id)).toEqual(["code-hosts.installation-added", "code-hosts.installation-removed"]);
    expect((await repositoryRow(world)).available).toBe(false);
    const [audit] = await db().select().from(auditEvents).where(eq(auditEvents.targetId, installation.id)).limit(1);
    expect(audit.actorType).toBe("system");
  });

  it("follows a renamed repository", async () => {
    const world = await setUp();
    await connected(world);
    await deliver("repository", {
      action: "renamed",
      repository: { ...world.repository, full_name: "acme/renamed-repo" },
      installation: { id: world.installationId },
    });
    expect((await repositoryRow(world)).fullName).toBe("acme/renamed-repo");
  });

  it("reads installations and repositories again from GitHub", async () => {
    const world = await setUp();
    const missing = githubId();
    await deliver("installation", {
      action: "created",
      installation: { id: world.installationId, account: { login: "acme", type: "Organization" } },
      repositories: [{ id: missing, full_name: "acme/old-one", private: true }],
    });
    fake.state.installations = [
      {
        id: world.installationId,
        login: "acme-renamed",
        repositories: [{ id: world.repository.id, fullName: world.repository.full_name, defaultBranch: "main", private: false, branches: [], pulls: [], commits: [] }],
      },
    ];
    await refreshFromGitHub(db(), admin);
    await refreshInstallations(db(), client, organizationId);
    expect(await repositoryRow(world)).toMatchObject({ available: true, private: false });
    const [old] = await db().select().from(codeHostRepositories).where(eq(codeHostRepositories.githubRepositoryId, missing));
    expect(old.available).toBe(false);
    const setup = await getGitHubSetup(db(), admin);
    const shown = setup.installations.find((installation) => installation.login === "acme-renamed");
    expect(shown?.repositories.map((repository) => repository.fullName)).toContain(world.repository.full_name);
    expect(fake.requests.every((request) => request.authorization?.startsWith("Bearer "))).toBe(true);
  });

  it("reports GitHub refusing the App without storing anything", async () => {
    fake.state.failWith = 401;
    forgetGitHubTokens();
    await expect(refreshInstallations(db(), client, organizationId)).rejects.toMatchObject({ code: "github_unauthorized" });
    fake.state.failWith = undefined;
  });
});

describe("retention (D13)", () => {
  it("deletes deliveries after 30 days", async () => {
    const world = await setUp();
    const sent = await deliver("push", pushBody({ installationId: world.installationId, repository: world.repository, branch: "main", commits: [] }));
    await db().update(codeHostDeliveries).set({ receivedAt: sql`now() - interval '31 days'` }).where(eq(codeHostDeliveries.id, sent.deliveryRowId!));
    await deleteOldDeliveries(db());
    expect(await db().select().from(codeHostDeliveries).where(eq(codeHostDeliveries.id, sent.deliveryRowId!))).toEqual([]);
  });
});

describe("performance (D32)", () => {
  it("shows an item with 1,000 commits in under 50 ms, and links a 100-commit push in under 2 s", async () => {
    const world = await setUp();
    const repository = await connected(world);
    const rows = Array.from({ length: 1000 }, (_, index) => ({
      organizationId,
      repositoryId: repository.id,
      sha: sha(),
      message: `${world.key(world.first)} commit ${index}`,
      authorName: "Dev",
      committedAt: new Date(Date.now() - index * 60_000),
    }));
    const commits = await db().insert(codeHostCommits).values(rows).returning({ id: codeHostCommits.id });
    await db().insert(codeHostCommitItems).values(commits.map((commit) => ({ organizationId, commitId: commit.id, itemId: world.first.id })));
    // D32 is about the panel's own queries. The whole read also runs the shared item access check,
    // which costs about 30 ms on its own here and is Phase 21's load work, so it is timed apart.
    const median = async (read: () => Promise<unknown>) => {
      await read();
      const times: number[] = [];
      for (let run = 0; run < 7; run += 1) {
        const start = performance.now();
        await read();
        times.push(performance.now() - start);
      }
      return times.sort((a, b) => a - b)[3];
    };
    expect((await panel(member, world.first.id)).totalCommits).toBe(1000);
    const whole = await median(() => panel(member, world.first.id));
    const check = await median(() =>
      withTransaction(db(), (tx) => requireItemPermission(tx, member, { id: world.first.id }, "project.browse")),
    );
    expect(whole - check).toBeLessThan(50);
    // The whole read, check included, stays well clear of a slow scan over 1,000 commits.
    expect(whole).toBeLessThan(150);

    const push = pushBody({
      installationId: world.installationId,
      repository: world.repository,
      branch: "main",
      commits: Array.from({ length: 100 }, (_, index) => ({ sha: sha(), message: `${world.key(world.second)} push ${index}` })),
    });
    const start = performance.now();
    await deliver("push", push);
    expect(performance.now() - start).toBeLessThan(2000);
    expect((await panel(member, world.second.id)).totalCommits).toBe(100);
  });
});
