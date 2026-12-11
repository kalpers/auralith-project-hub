import { generateKeyPairSync, randomInt, randomUUID } from "node:crypto";

import { and, eq } from "drizzle-orm";

import type { GitHubSettings } from "../../src/config/runtime";
import { getDatabase } from "../../src/db";
import { codeHostDeliveries } from "../../src/db/schema";
import { signatureFor } from "../../src/modules/code-hosts/code-host-rules";
import { processDelivery, receiveDelivery } from "../../src/modules/code-hosts/deliveries";
import type { GitHubClient } from "../../src/modules/code-hosts/github-client";
import { getTestOrganizationId } from "./organization";

/** The webhook secret tests sign with. */
export const WEBHOOK_SECRET = "test-webhook-secret-of-some-length";

let pem: string | undefined;
/** A fresh RSA key for the App, made once per test file. */
export function testAppKey(): string {
  pem ??= generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  return pem;
}

export function testGitHubSettings(apiUrl: string): GitHubSettings {
  return { appId: "4242", privateKey: testAppKey(), webhookSecret: WEBHOOK_SECRET, apiUrl, webUrl: "https://github.com" };
}

/** A GitHub ID nobody else in the shared test database uses. */
export const githubId = () => randomInt(1, 2 ** 31 - 1);
export const sha = () => randomUUID().replaceAll("-", "").padEnd(40, "0").slice(0, 40);

/** A repository as GitHub's webhooks describe it. */
export function repositoryBody(id: number, fullName: string) {
  return { id, full_name: fullName, default_branch: "main", html_url: `https://github.com/${fullName}`, private: true };
}

export type Sent = { outcome: string; deliveryRowId: string | null };

/** Signs and sends a webhook body to the receiver, as GitHub would. */
export async function send(event: string, body: unknown, deliveryId: string = randomUUID()): Promise<Sent> {
  const bytes = Buffer.from(JSON.stringify(body));
  const outcome = await receiveDelivery(getDatabase(), WEBHOOK_SECRET, {
    event,
    deliveryId,
    signature: signatureFor(WEBHOOK_SECRET, bytes),
    body: bytes,
  });
  const [row] = await getDatabase()
    .select({ id: codeHostDeliveries.id })
    .from(codeHostDeliveries)
    .where(and(eq(codeHostDeliveries.organizationId, await getTestOrganizationId()), eq(codeHostDeliveries.deliveryId, deliveryId)));
  return { outcome, deliveryRowId: row?.id ?? null };
}

/** Sends a webhook body and links it at once, as the outbox would after the reply. */
export async function deliver(event: string, body: unknown, client?: GitHubClient): Promise<Sent> {
  const sent = await send(event, body);
  if (sent.deliveryRowId) await processDelivery(getDatabase(), client, sent.deliveryRowId);
  return sent;
}

export function pushBody(options: {
  installationId: number;
  repository: ReturnType<typeof repositoryBody>;
  branch: string;
  commits: { sha: string; message: string }[];
  after?: string;
  deleted?: boolean;
  before?: string;
}) {
  return {
    ref: `refs/heads/${options.branch}`,
    before: options.before ?? "0".repeat(40),
    after: options.deleted ? "0".repeat(40) : (options.after ?? sha()),
    deleted: options.deleted ?? false,
    commits: options.commits.map((commit) => ({
      id: commit.sha,
      message: commit.message,
      timestamp: new Date().toISOString(),
      url: `https://github.com/${options.repository.full_name}/commit/${commit.sha}`,
      author: { name: "Dev Person", email: "dev.person@example.com", username: "dev-person" },
    })),
    repository: options.repository,
    installation: { id: options.installationId },
    pusher: { name: "dev-person", email: "dev.person@example.com" },
  };
}

export function pullBody(options: {
  installationId: number;
  repository: ReturnType<typeof repositoryBody>;
  number: number;
  title: string;
  head: string;
  state?: "open" | "closed";
  merged?: boolean;
  updatedAt?: string;
}) {
  return {
    action: "edited",
    number: options.number,
    pull_request: {
      number: options.number,
      title: options.title,
      body: "A description that is never kept",
      state: options.state ?? "open",
      merged: options.merged ?? false,
      draft: false,
      html_url: `https://github.com/${options.repository.full_name}/pull/${options.number}`,
      updated_at: options.updatedAt ?? new Date().toISOString(),
      head: { ref: options.head },
      base: { ref: "main" },
      user: { login: "dev-person" },
    },
    repository: options.repository,
    installation: { id: options.installationId },
  };
}
