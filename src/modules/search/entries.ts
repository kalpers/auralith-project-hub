import { and, asc, eq, gt, isNull, sql, type SQL } from "drizzle-orm";
import { z } from "zod";

import { itemComments, itemSearchEntries, organizations, projects, workItemLabels, workItems } from "@/db/schema";
import type { JobKind } from "@/infrastructure/jobs/job-definitions";
import type { Transaction } from "@/infrastructure/transactions/with-transaction";
import { readRichText } from "@/modules/work-items/content";
import { formatItemKey } from "@/modules/work-items/item-rules";

import { documentText, indexedText, isSearchLanguage, REINDEX_BATCH, type SearchLanguage } from "./search-rules";

// Parts of other commands, given their transaction (Phase 14 D10), adapted from the Knowledge
// Hub's search entries. A row holds text only; who may see it is decided by its item when searching.

/**
 * The organization's language. Shared while writing, so a change of language waits for writes in
 * progress, and they for it.
 */
export async function searchLanguage(
  tx: Transaction,
  organizationId: string,
  options: { forWriting?: boolean } = {},
): Promise<SearchLanguage> {
  const query = tx
    .select({ language: organizations.searchLanguage })
    .from(organizations)
    .where(eq(organizations.id, organizationId))
    .$dynamic();
  const [row] = options.forWriting ? await query.for("share") : await query;
  return isSearchLanguage(row?.language) ? row.language : "english";
}

/** Summary first, then key and labels, then text (D10). */
export function vectorOf(language: SearchLanguage | SQL, title: SQL | string, labels: SQL | string, body: SQL | string): SQL {
  const config = sql`${language}::regconfig`;
  return sql`setweight(to_tsvector(${config}, ${title}), 'A') || setweight(to_tsvector(${config}, ${labels}), 'B') || setweight(to_tsvector(${config}, ${body}), 'C')`;
}

/** After an item's summary, labels or description change, or it is created. */
export async function refreshItemEntry(tx: Transaction, itemId: string): Promise<void> {
  const [item] = await tx
    .select({
      organizationId: workItems.organizationId,
      projectId: workItems.projectId,
      number: workItems.number,
      summary: workItems.summary,
      description: workItems.description,
      descriptionSchema: workItems.descriptionSchema,
      projectKey: projects.key,
    })
    .from(workItems)
    .innerJoin(projects, eq(projects.id, workItems.projectId))
    .where(eq(workItems.id, itemId));
  if (!item) return;
  const labelRows = await tx
    .select({ label: workItemLabels.label })
    .from(workItemLabels)
    .where(eq(workItemLabels.itemId, itemId))
    .orderBy(asc(sql`lower(${workItemLabels.label})`));
  const language = await searchLanguage(tx, item.organizationId, { forWriting: true });
  const title = indexedText(item.summary);
  // The key whole and as its project and number, so "WEB-12" and "12" both find it.
  const labels = indexedText(
    [formatItemKey(item.projectKey, item.number), item.projectKey, String(item.number), ...labelRows.map((row) => row.label)].join(" "),
  );
  const body = documentText(readRichText(item.descriptionSchema, item.description));
  await tx.delete(itemSearchEntries).where(and(eq(itemSearchEntries.itemId, itemId), isNull(itemSearchEntries.commentId)));
  await tx.insert(itemSearchEntries).values({
    organizationId: item.organizationId,
    projectId: item.projectId,
    itemId,
    commentId: null,
    title,
    labels,
    body,
    vector: vectorOf(language, title, labels, body),
    updatedAt: sql`now()`,
  });
}

/** After a comment is added, edited or deleted. A deleted comment has no row (D9). */
export async function refreshCommentEntry(tx: Transaction, commentId: string): Promise<void> {
  const [comment] = await tx.select().from(itemComments).where(eq(itemComments.id, commentId));
  await tx.delete(itemSearchEntries).where(eq(itemSearchEntries.commentId, commentId));
  if (!comment || comment.deletedAt || comment.body === null) return;
  const language = await searchLanguage(tx, comment.organizationId, { forWriting: true });
  const body = documentText(readRichText(comment.bodySchema, comment.body));
  await tx.insert(itemSearchEntries).values({
    organizationId: comment.organizationId,
    projectId: comment.projectId,
    itemId: comment.itemId,
    commentId,
    body,
    vector: vectorOf(language, "", "", body),
    updatedAt: sql`now()`,
  });
}

export const SEARCH_REINDEX_JOB = "search.reindex";
export const SEARCH_REBUILD_JOB = "search.rebuild-vectors";

const after = z.uuid();
const reindexCursor = z.strictObject({ phase: z.enum(["items", "comments"]), after });
const counts = z.strictObject({ items: z.number().int().nonnegative(), comments: z.number().int().nonnegative() });

/**
 * Builds every item's and comment's row from what is stored now, as the commands would (D13). Queued
 * by the migration that adds search; safe to run again. 200 rows per batch.
 */
const reindex: JobKind<Record<string, never>, z.infer<typeof reindexCursor> & z.infer<typeof counts>, z.infer<typeof counts>> = {
  input: z.strictObject({}),
  cursor: reindexCursor.extend(counts.shape),
  result: counts,
  step: async ({ tx, organizationId, cursor }) => {
    const at = cursor ?? { phase: "items" as const, after: "00000000-0000-0000-0000-000000000000", items: 0, comments: 0 };
    if (at.phase === "items") {
      const batch = await tx
        .select({ id: workItems.id })
        .from(workItems)
        .where(and(eq(workItems.organizationId, organizationId), gt(workItems.id, at.after)))
        .orderBy(asc(workItems.id))
        .limit(REINDEX_BATCH);
      for (const { id } of batch) await refreshItemEntry(tx, id);
      const items = at.items + batch.length;
      const next =
        batch.length < REINDEX_BATCH
          ? { phase: "comments" as const, after: "00000000-0000-0000-0000-000000000000", items, comments: at.comments }
          : { ...at, after: batch.at(-1)!.id, items };
      return { processed: batch.length, done: false, cursor: next };
    }
    const batch = await tx
      .select({ id: itemComments.id })
      .from(itemComments)
      .where(and(eq(itemComments.organizationId, organizationId), gt(itemComments.id, at.after), isNull(itemComments.deletedAt)))
      .orderBy(asc(itemComments.id))
      .limit(REINDEX_BATCH);
    for (const { id } of batch) await refreshCommentEntry(tx, id);
    const comments = at.comments + batch.length;
    if (batch.length < REINDEX_BATCH) {
      return { processed: batch.length, done: true, result: { items: at.items, comments } };
    }
    return { processed: batch.length, done: false, cursor: { ...at, after: batch.at(-1)!.id, comments } };
  },
};

const rebuildCursor = z.strictObject({ after, rows: z.number().int().nonnegative() });

/**
 * Rebuilds every row's vector from its stored text in the organization's language, after it
 * changes (D12). Rows written meanwhile already use the new language.
 */
const rebuild: JobKind<Record<string, never>, z.infer<typeof rebuildCursor>, { rows: number }> = {
  input: z.strictObject({}),
  cursor: rebuildCursor,
  result: z.strictObject({ rows: z.number().int().nonnegative() }),
  step: async ({ tx, organizationId, cursor }) => {
    const at = cursor ?? { after: "00000000-0000-0000-0000-000000000000", rows: 0 };
    const language = await searchLanguage(tx, organizationId);
    const batch = await tx
      .select({ id: itemSearchEntries.id })
      .from(itemSearchEntries)
      .where(and(eq(itemSearchEntries.organizationId, organizationId), gt(itemSearchEntries.id, at.after)))
      .orderBy(asc(itemSearchEntries.id))
      .limit(REINDEX_BATCH);
    if (batch.length > 0) {
      await tx
        .update(itemSearchEntries)
        .set({
          vector: vectorOf(language, sql`${itemSearchEntries.title}`, sql`${itemSearchEntries.labels}`, sql`${itemSearchEntries.body}`),
        })
        .where(
          and(
            eq(itemSearchEntries.organizationId, organizationId),
            gt(itemSearchEntries.id, at.after),
            sql`${itemSearchEntries.id} <= ${batch.at(-1)!.id}`,
          ),
        );
    }
    const rows = at.rows + batch.length;
    if (batch.length < REINDEX_BATCH) return { processed: batch.length, done: true, result: { rows } };
    return { processed: batch.length, done: false, cursor: { after: batch.at(-1)!.id, rows } };
  },
};

export const searchJobKinds = { [SEARCH_REINDEX_JOB]: reindex, [SEARCH_REBUILD_JOB]: rebuild };
