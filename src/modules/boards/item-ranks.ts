import { and, asc, count, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { z } from "zod";

import { backgroundJobs, workItems } from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import type { JobKind } from "@/infrastructure/jobs/job-definitions";
import { queueJob } from "@/infrastructure/jobs/queue-job";
import type { Transaction } from "@/infrastructure/transactions/with-transaction";
import { itemFilter } from "@/modules/permissions/item-access";

import { RANK_REBALANCE_BATCH } from "./board-rules";
import { MAX_RANK_LENGTH, rankBetween, spacedRank } from "./rank";

/** Rank keys compared byte by byte, as `rank.ts` orders them (D15). */
export const rankOrder = sql`${workItems.rank} collate "C"`;

/**
 * Locks a project's ranks for the transaction (D16). Moves and new items take it shared, so they
 * run side by side; a batch of the rebalance takes it alone. Taken before any row lock, so it can't
 * deadlock with them.
 */
export async function lockRanks(
  tx: Transaction,
  projectId: string,
  mode: "shared" | "exclusive",
): Promise<void> {
  const key = sql`hashtextextended(${`ranks:${projectId}`}, 0)`;
  await tx.execute(
    mode === "shared"
      ? sql`select pg_advisory_xact_lock_shared(${key})`
      : sql`select pg_advisory_xact_lock(${key})`,
  );
}

async function lastRank(tx: Transaction, projectId: string): Promise<string | null> {
  const [last] = await tx
    .select({ rank: workItems.rank })
    .from(workItems)
    .where(eq(workItems.projectId, projectId))
    .orderBy(desc(rankOrder))
    .limit(1);
  return last?.rank ?? null;
}

/** A new item goes to the bottom (D15). The caller holds the rank lock shared. */
export async function rankForNewItem(tx: Transaction, projectId: string): Promise<string> {
  return rankBetween(await lastRank(tx, projectId), null);
}

/** Where a card goes: right after one card, or right before one (D10, D13). */
export type CardPosition = { afterItemId: string } | { beforeItemId: string };

/** The board moved on since the person saw it: an anchor card is gone, or another move took the gap. */
export class BoardChangedError extends AppError {
  constructor() {
    super("conflict");
    this.name = "BoardChangedError";
  }
}

/**
 * Gives an item the key next to a card the person can see (D15). The neighbour on the other side is
 * found among all the project's items, hidden ones included, so the key never equals another; only
 * the moved row changes. Queues a rebalance when keys grow long (D16).
 */
export async function placeItem(
  tx: Transaction,
  item: { id: string; projectId: string; organizationId: string },
  position: CardPosition,
  viewerUserId: string,
): Promise<void> {
  const anchorId = "afterItemId" in position ? position.afterItemId : position.beforeItemId;
  const [anchor] =
    anchorId === item.id
      ? []
      : await tx
          .select({ rank: workItems.rank })
          .from(workItems)
          .where(
            and(
              eq(workItems.id, anchorId),
              eq(workItems.projectId, item.projectId),
              itemFilter(viewerUserId, "project.browse", item.projectId),
            ),
          );
  if (!anchor) throw new BoardChangedError();
  const after = "afterItemId" in position;
  const [neighbour] = await tx
    .select({ rank: workItems.rank })
    .from(workItems)
    .where(
      and(
        eq(workItems.projectId, item.projectId),
        ne(workItems.id, item.id),
        after ? sql`${rankOrder} > ${anchor.rank}` : sql`${rankOrder} < ${anchor.rank}`,
      ),
    )
    .orderBy(after ? asc(rankOrder) : desc(rankOrder))
    .limit(1);
  const rank = after
    ? rankBetween(anchor.rank, neighbour?.rank ?? null)
    : rankBetween(neighbour?.rank ?? null, anchor.rank);
  await tx.update(workItems).set({ rank }).where(eq(workItems.id, item.id));
  if (rank.length > MAX_RANK_LENGTH) await queueRebalance(tx, item);
}

/** Whether an error is two moves taking the same rank at once (D15). */
export function isRankCollision(error: unknown): boolean {
  let cause = error;
  for (let depth = 0; depth < 5 && cause instanceof Error; depth += 1) {
    const { code, constraint_name } = cause as { code?: unknown; constraint_name?: unknown };
    if (code === "23505" && constraint_name === "work_items_rank_unique") return true;
    cause = cause.cause;
  }
  return false;
}

export const REBALANCE_JOB = "boards.rebalance-ranks";

/** Queues one rebalance per project at a time (D16). A system job: it changes order, not access. */
export async function queueRebalance(
  tx: Transaction,
  project: { projectId: string; organizationId: string },
): Promise<void> {
  const [active] = await tx
    .select({ id: backgroundJobs.id })
    .from(backgroundJobs)
    .where(
      and(
        eq(backgroundJobs.kind, REBALANCE_JOB),
        inArray(backgroundJobs.status, ["queued", "running"]),
        sql`${backgroundJobs.input} ->> 'projectId' = ${project.projectId}`,
      ),
    );
  if (active) return;
  await queueJob(tx, rebalanceKinds, {
    organizationId: project.organizationId,
    kind: REBALANCE_JOB,
    requestedByUserId: null,
    input: { projectId: project.projectId },
  });
}

const input = z.strictObject({ projectId: z.uuid() });
const result = z.strictObject({ rewritten: z.number().int().nonnegative() });
const cursor = z.strictObject({
  /** New keys start with this, which is above every key there was when the job began. */
  prefix: z.string().min(1).max(200),
  /** How many items had old keys at the start, and the next spaced key to hand out, counting down. */
  count: z.number().int().nonnegative(),
  next: z.number().int(),
  rewritten: z.number().int().nonnegative(),
});

type Input = z.infer<typeof input>;
type Cursor = z.infer<typeof cursor>;
type Result = z.infer<typeof result>;

/**
 * Gives a project's items short, evenly spaced keys again, in the same order (D16). Old keys are
 * all below `prefix` and new keys all above it, and the job works down from the last item, so at
 * every moment the order is the same as before. Each batch holds the rank lock alone, so no move or
 * new item lands while it runs; between batches they carry on as usual.
 */
const rebalanceRanks: JobKind<Input, Cursor, Result> = {
  input,
  cursor,
  result,
  step: async ({ tx, input: job, cursor: at }) => {
    await lockRanks(tx, job.projectId, "exclusive");
    let state = at;
    if (!state) {
      const last = await lastRank(tx, job.projectId);
      if (last === null) return { processed: 0, done: true, result: { rewritten: 0 } };
      const [{ total }] = await tx
        .select({ total: count() })
        .from(workItems)
        .where(eq(workItems.projectId, job.projectId));
      state = { prefix: rankBetween(last, null), count: total, next: total, rewritten: 0 };
    }
    const { prefix } = state;
    const items = await tx
      .select({ id: workItems.id })
      .from(workItems)
      .where(and(eq(workItems.projectId, job.projectId), sql`${rankOrder} < ${prefix}`))
      .orderBy(desc(rankOrder))
      .limit(RANK_REBALANCE_BATCH)
      .for("no key update");
    const [lowest] = await tx
      .select({ rank: workItems.rank })
      .from(workItems)
      .where(and(eq(workItems.projectId, job.projectId), sql`${rankOrder} >= ${prefix}`))
      .orderBy(asc(rankOrder))
      .limit(1);
    let ceiling = lowest?.rank ?? null;
    let { next, rewritten } = state;
    let stopped = false;
    const before = rewritten;
    for (const item of items) {
      const spaced = next >= 1 && next <= state.count ? spacedRank(next, state.count, prefix) : null;
      let rank: string | null = null;
      if (spaced !== null && (ceiling === null || spaced < ceiling)) rank = spaced;
      else if (ceiling === null || ceiling > prefix) rank = rankBetween(prefix, ceiling);
      if (rank === null) {
        // A key equal to the prefix leaves no room; the order is still right, only less spaced.
        stopped = true;
        break;
      }
      await tx.update(workItems).set({ rank }).where(eq(workItems.id, item.id));
      ceiling = rank;
      next -= 1;
      rewritten += 1;
    }
    if (!stopped && items.length === RANK_REBALANCE_BATCH) {
      return {
        processed: rewritten - before,
        total: state.count,
        done: false,
        cursor: { ...state, next, rewritten },
      };
    }
    return { processed: rewritten - before, total: state.count, done: true, result: { rewritten } };
  },
};

export const rebalanceKinds = { [REBALANCE_JOB]: rebalanceRanks };
