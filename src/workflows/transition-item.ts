import { and, eq, sql } from "drizzle-orm";

import type { Database } from "@/db";
import { resolutions, workItemLabels, workItems } from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import { runIdempotent } from "@/infrastructure/idempotency/run-idempotent";
import type { JsonValue } from "@/infrastructure/idempotency/request-hash";
import { withTransaction, type Transaction } from "@/infrastructure/transactions/with-transaction";
import { announceItemChange } from "@/modules/live-updates/live-events";
import { requireUser, type Actor } from "@/modules/permissions/authorize";
import { requireItemPermission, type AuthorizedItem } from "@/modules/permissions/item-access";
import { writeHistory, type HistoryEntry, type HistoryNotice } from "@/modules/work-items/history";
import {
  findTransition,
  missingFields,
  resolutionAfter,
  type RequirableField,
  type RulePermission,
} from "@/modules/workflows/workflow-rules";
import { loadWorkflow } from "@/modules/workflows/workflows";

/** Why a move was refused, for the screen to say (D11). Only for people who can view the item. */
export type TransitionRefusal =
  | { reason: "stale"; currentStatusId: string }
  | { reason: "no-transition" }
  | { reason: "permission"; permission: RulePermission }
  | { reason: "fields"; fields: RequirableField[] };

/** A move the workflow doesn't allow. Rolls the command back, so its idempotency key can be used again. */
export class TransitionRefusedError extends AppError {
  constructor(readonly refusal: TransitionRefusal) {
    super("conflict");
    this.name = "TransitionRefusedError";
  }
}

export type TransitionInput = {
  itemId: string;
  /** The status the screen showed; if it has changed, nothing moves (2.9, D11). */
  shownStatusId: string;
  toStatusId: string;
  /** Only when moving into Done; none gives the default (D10). */
  resolutionId: string | null;
  requestKey: string;
};

/**
 * The transition command (`README.md` 4, 3.5, 3.6, D11, D12): every status change an item makes
 * goes through here, except the status move after a published workflow change (C1). In one
 * transaction it locks the item, checks "transition items" on it, the status the screen showed,
 * that the workflow has a transition from the current status (or from any) to the target, the
 * transition's extra permission and required fields, and then sets the status and resolution,
 * writes history and announces the change. A retry with the same key moves once.
 */
export async function transitionItem(
  database: Database,
  actor: Actor | null,
  input: TransitionInput,
): Promise<{ itemId: string }> {
  return withTransaction(database, async (tx) => {
    const user = await requireUser(tx, actor);
    const { requestKey, ...request } = input;
    let authorized: AuthorizedItem | undefined;
    return runIdempotent(tx, {
      organizationId: user.organizationId,
      actorUserId: user.id,
      operation: "items.transition",
      key: requestKey,
      input: request as unknown as JsonValue,
      authorize: async () => {
        authorized = await requireItemPermission(tx, actor, { id: input.itemId }, "items.transition", {
          lock: true,
        });
      },
      execute: async () => {
        await applyTransition(tx, authorized!, input);
        return { itemId: input.itemId };
      },
    });
  });
}

/**
 * The transition's checks and writes, for an item already locked and authorized with "transition
 * items" in the caller's transaction (D11). `transitionItem` uses it, and so does the board's move
 * (Phase 7 D10), so both apply the same rules and write the status in this one place (Phase 6 C1).
 */
export async function applyTransition(
  tx: Transaction,
  authorized: AuthorizedItem,
  input: Pick<TransitionInput, "shownStatusId" | "toStatusId" | "resolutionId">,
  /** Bulk edit tells people once for the whole edit instead (Phase 14 C5). */
  notice: HistoryNotice = {},
): Promise<void> {
  const { user, item, project, permissions } = authorized;
  if (item.statusId !== input.shownStatusId) {
    throw new TransitionRefusedError({ reason: "stale", currentStatusId: item.statusId });
  }
  const { statuses, transitions } = await loadWorkflow(tx, project.id, { lock: true });
  const target = statuses.find((status) => status.id === input.toStatusId && !status.removed);
  const transition = target && findTransition(transitions, item.statusId, target.id);
  if (!target || !transition) throw new TransitionRefusedError({ reason: "no-transition" });
  if (transition.permission && !permissions.has(transition.permission)) {
    throw new TransitionRefusedError({ reason: "permission", permission: transition.permission });
  }
  if (transition.requiredFields.length > 0) {
    const labels = await tx
      .select({ label: workItemLabels.label })
      .from(workItemLabels)
      .where(eq(workItemLabels.itemId, item.id));
    const missing = missingFields(transition.requiredFields, {
      assigneeUserId: item.assigneeUserId,
      dueDate: item.dueDate,
      labels: labels.map((row) => row.label),
      hasDescription: item.description !== null,
    });
    if (missing.length > 0) throw new TransitionRefusedError({ reason: "fields", fields: missing });
  }

  const known = await tx
    .select({ id: resolutions.id, isDefault: resolutions.isDefault, archived: sql<boolean>`${resolutions.archivedAt} is not null` })
    .from(resolutions)
    .where(eq(resolutions.organizationId, item.organizationId));
  if (input.resolutionId !== null) {
    if (target.category !== "done" || !known.some((r) => r.id === input.resolutionId && !r.archived)) {
      throw new AppError("validation_failed");
    }
  }
  const fallback = known.find((r) => r.isDefault)!;
  const resolutionId = resolutionAfter({
    to: target.category,
    current: item.resolutionId,
    chosen: input.resolutionId,
    fallback: fallback.id,
  });

  await tx
    .update(workItems)
    .set({
      statusId: target.id,
      resolutionId,
      statusChangedAt: sql`now()`,
      version: sql`${workItems.version} + 1`,
      updatedAt: sql`now()`,
    })
    .where(and(eq(workItems.id, item.id), eq(workItems.statusId, item.statusId)));
  const entries: HistoryEntry[] = [{ field: "status", from: item.statusId, to: target.id }];
  if (resolutionId !== item.resolutionId) {
    entries.push({ field: "resolution", from: item.resolutionId, to: resolutionId });
  }
  await writeHistory(tx, item, user.id, entries, notice);
  await announceItemChange(tx, {
    projectId: project.id,
    itemId: item.id,
    parentId: item.parentId,
    change: "updated",
  });
}
