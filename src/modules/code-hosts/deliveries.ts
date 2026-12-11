import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";

import type { Database } from "@/db";
import { codeHostDeliveries, codeHostInstallations, codeHostRepositories, organizations } from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import { writeOutboxEvent } from "@/infrastructure/outbox/write-outbox-event";
import { RETENTION } from "@/infrastructure/retention";
import { withTransaction, type Transaction } from "@/infrastructure/transactions/with-transaction";
import { writeAuditEvent } from "@/modules/auditing/write-audit-event";

import { findKeys, isSignedBy } from "./code-host-rules";
import { codeHostEventDefinitions } from "./code-host-event-definitions";
import {
  deliveryDataSchema,
  keysOfDelivery,
  parseDelivery,
  SUBSCRIBED_EVENTS,
  type DeliveredCommit,
  type DeliveryData,
} from "./delivery-rules";
import { GitHubError, type GitHubClient } from "./github-client";
import {
  ChangedItems,
  installationFor,
  isConnected,
  markUnavailable,
  removeBranch,
  resolveKeys,
  saveBranch,
  saveCommits,
  saveInstallation,
  savePullRequest,
  saveRepository,
} from "./linking";

/**
 * GitHub's webhook deliveries (Phase 23 C2, D4): checked, reduced and stored by the receiver, then
 * linked to items by the outbox, after the reply.
 */

export type WebhookRequest = {
  /** `X-GitHub-Event`. */
  event: string | null;
  /** `X-GitHub-Delivery`. */
  deliveryId: string | null;
  /** `X-Hub-Signature-256`. */
  signature: string | null;
  body: Uint8Array;
};

export type ReceiveOutcome = "queued" | "repeat" | "ignored";

const deliveryIdSchema = z.string().regex(/^[A-Za-z0-9-]{1,100}$/);

/**
 * Checks and stores one delivery. Off (no secret): not found, as if there were no receiver. A bad
 * signature: unauthenticated, with nothing read or stored. A body that isn't what GitHub sends:
 * not valid. A repeat of a stored delivery changes nothing (D4).
 */
export async function receiveDelivery(
  database: Database,
  secret: string | undefined,
  request: WebhookRequest,
): Promise<ReceiveOutcome> {
  if (!secret) throw new AppError("not_found");
  if (!isSignedBy(secret, request.body, request.signature)) throw new AppError("unauthenticated");
  const deliveryId = deliveryIdSchema.safeParse(request.deliveryId);
  if (!deliveryId.success || !request.event) throw new AppError("validation_failed");
  if (!(SUBSCRIBED_EVENTS as readonly string[]).includes(request.event)) return "ignored";

  let data: DeliveryData | null;
  try {
    data = parseDelivery(request.event, JSON.parse(Buffer.from(request.body).toString("utf8")));
  } catch {
    throw new AppError("validation_failed");
  }
  if (!data) return "ignored";
  const kept = data;

  return withTransaction(database, async (tx) => {
    const [organization] = await tx.select({ id: organizations.id }).from(organizations).limit(1);
    if (!organization) throw new AppError("not_found");
    const [row] = await tx
      .insert(codeHostDeliveries)
      .values({
        organizationId: organization.id,
        deliveryId: deliveryId.data,
        event: request.event!,
        githubRepositoryId: "repository" in kept ? kept.repository.id : null,
        data: kept as unknown as Record<string, unknown>,
      })
      .onConflictDoNothing()
      .returning({ id: codeHostDeliveries.id });
    if (!row) return "repeat";
    await writeOutboxEvent(tx, codeHostEventDefinitions, {
      organizationId: organization.id,
      event: "code-hosts.delivery-received",
      payload: { deliveryId: row.id },
    });
    return "queued";
  });
}

/** Commits are written this many to a transaction (D24). */
const COMMIT_BATCH = 500;

/**
 * Links one stored delivery to items. A push GitHub cut short first fetches the rest, outside any
 * transaction (D24). Commits are written in batches; the rest, and marking the delivery done, in a
 * last transaction. Safe to run again: everything it writes is written as "make it so".
 */
export async function processDelivery(
  database: Database,
  client: GitHubClient | undefined,
  id: string,
  signal?: AbortSignal,
): Promise<void> {
  const [stored] = await database.select().from(codeHostDeliveries).where(eq(codeHostDeliveries.id, id));
  if (!stored || stored.status !== "pending" || !stored.data) return;
  const parsed = deliveryDataSchema.safeParse(stored.data);
  if (!parsed.success) {
    await finish(database, id, "failed", "invalid_data");
    return;
  }
  const data = parsed.data;

  if (data.kind === "push" && !data.deleted) {
    let commits: DeliveredCommit[] = data.commits;
    if (data.truncated && client && data.headSha) {
      try {
        const fetched = await client.compareCommits(data.installationId, data.repository.fullName, data.before, data.headSha, signal);
        const seen = new Set(commits.map((commit) => commit.sha));
        commits = [...commits, ...fetched.filter((commit) => !seen.has(commit.sha))];
      } catch (error) {
        // A repository the App can no longer read can't become readable by retrying.
        if (!(error instanceof GitHubError) || error.code === "github_rate_limited" || error.code === "github_unavailable") {
          throw error;
        }
      }
    }
    for (let start = 0; start < commits.length; start += COMMIT_BATCH) {
      const batch = commits.slice(start, start + COMMIT_BATCH);
      await withTransaction(database, async (tx) => {
        const repositoryId = await repositoryOf(tx, stored.organizationId, data.installationId, data.repository, false);
        if (!(await isConnected(tx, repositoryId))) return;
        const keys = keysOfDelivery({ ...data, commits: batch });
        const resolved = await resolveKeys(tx, stored.organizationId, repositoryId, keys);
        const changed = new ChangedItems();
        await saveCommits(tx, stored.organizationId, repositoryId, batch, resolved, changed);
        await changed.announce(tx);
      });
    }
  }

  await withTransaction(database, async (tx) => {
    const [locked] = await tx
      .select({ status: codeHostDeliveries.status })
      .from(codeHostDeliveries)
      .where(eq(codeHostDeliveries.id, id))
      .for("update");
    if (locked?.status !== "pending") return;
    const outcome = await apply(tx, stored.organizationId, data);
    await finishIn(tx, id, outcome);
  });
}

async function repositoryOf(
  tx: Transaction,
  organizationId: string,
  githubInstallationId: number,
  repository: Extract<DeliveryData, { repository: unknown }>["repository"],
  delivered: boolean,
): Promise<string> {
  const installationId = await installationFor(tx, organizationId, githubInstallationId, repository.fullName);
  return saveRepository(tx, organizationId, installationId, repository, { delivered });
}

/** Everything but a push's commits. Returns whether the delivery mattered. */
async function apply(tx: Transaction, organizationId: string, data: DeliveryData): Promise<"processed" | "ignored"> {
  switch (data.kind) {
    case "installation":
      return applyInstallation(tx, organizationId, data);
    case "installation-repositories": {
      const installationId = await installationFor(tx, organizationId, data.installationId, "");
      for (const repository of data.added) await saveRepository(tx, organizationId, installationId, repository);
      await markUnavailable(tx, organizationId, data.removed.map((repository) => repository.id));
      return "processed";
    }
    case "repository": {
      if (data.action === "deleted") {
        await markUnavailable(tx, organizationId, [data.repository.id]);
      } else {
        await repositoryOf(tx, organizationId, data.installationId, data.repository, false);
      }
      return "processed";
    }
    default:
      break;
  }

  const repositoryId = await repositoryOf(tx, organizationId, data.installationId, data.repository, true);
  if (!(await isConnected(tx, repositoryId))) return "ignored";
  const changed = new ChangedItems();
  // A push's commits were linked in their own batches; here only its branch.
  const keys = data.kind === "push" ? (data.deleted ? [] : findKeys(data.branch).map((found) => found.key)) : keysOfDelivery(data);
  const resolved = await resolveKeys(tx, organizationId, repositoryId, keys);
  switch (data.kind) {
    case "push":
      if (data.deleted) await removeBranch(tx, repositoryId, data.branch, changed);
      else await saveBranch(tx, organizationId, repositoryId, { name: data.branch, headSha: data.headSha }, resolved, changed);
      break;
    case "branch-created":
      await saveBranch(tx, organizationId, repositoryId, { name: data.branch }, resolved, changed);
      break;
    case "branch-deleted":
      await removeBranch(tx, repositoryId, data.branch, changed);
      break;
    case "pull-request":
      await savePullRequest(tx, organizationId, repositoryId, data.pullRequest, resolved, changed);
      break;
  }
  await changed.announce(tx);
  return "processed";
}

async function applyInstallation(
  tx: Transaction,
  organizationId: string,
  data: Extract<DeliveryData, { kind: "installation" }>,
): Promise<"processed"> {
  if (data.action === "deleted") {
    const [row] = await tx
      .update(codeHostInstallations)
      .set({ removedAt: sql`now()`, updatedAt: sql`now()` })
      .where(
        and(
          eq(codeHostInstallations.organizationId, organizationId),
          eq(codeHostInstallations.githubInstallationId, data.installationId),
        ),
      )
      .returning({ id: codeHostInstallations.id });
    if (row) {
      await tx
        .update(codeHostRepositories)
        .set({ available: false, updatedAt: sql`now()` })
        .where(eq(codeHostRepositories.installationId, row.id));
      await writeAuditEvent(tx, {
        organizationId,
        event: "code-hosts.installation-removed",
        actor: { type: "system" },
        target: { type: "code_host_installation", id: row.id },
        details: {},
      });
    }
    return "processed";
  }
  const suspended = data.action === "suspend" ? true : data.action === "unsuspend" ? false : undefined;
  const [before] = await tx
    .select({ id: codeHostInstallations.id, removedAt: codeHostInstallations.removedAt })
    .from(codeHostInstallations)
    .where(
      and(
        eq(codeHostInstallations.organizationId, organizationId),
        eq(codeHostInstallations.githubInstallationId, data.installationId),
      ),
    );
  const installationId = await saveInstallation(tx, organizationId, {
    githubInstallationId: data.installationId,
    login: data.account.login,
    type: data.account.type,
    suspended,
  });
  for (const repository of data.repositories) await saveRepository(tx, organizationId, installationId, repository);
  if (data.action === "created" && (!before || before.removedAt)) {
    await writeAuditEvent(tx, {
      organizationId,
      event: "code-hosts.installation-added",
      actor: { type: "system" },
      target: { type: "code_host_installation", id: installationId },
      details: {},
    });
  }
  return "processed";
}

async function finishIn(tx: Transaction, id: string, status: "processed" | "ignored" | "failed", errorCode?: string) {
  await tx
    .update(codeHostDeliveries)
    .set({ status, errorCode: errorCode ?? null, data: null, processedAt: sql`now()` })
    .where(eq(codeHostDeliveries.id, id));
}

async function finish(database: Database, id: string, status: "failed", errorCode: string) {
  await withTransaction(database, (tx) => finishIn(tx, id, status, errorCode));
}

/** Deletes deliveries received more than 30 days ago (D13). */
export async function deleteOldDeliveries(database: Database): Promise<void> {
  await database
    .delete(codeHostDeliveries)
    .where(sql`${codeHostDeliveries.receivedAt} < now() - make_interval(days => ${RETENTION.codeHostDeliveryDays})`);
}
