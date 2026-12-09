import { and, asc, count, countDistinct, desc, eq, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { photosOf } from "@/modules/organization/profiles";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";

import type { Database } from "@/db";
import { commentReactions, itemComments, users } from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import type { JsonValue } from "@/infrastructure/idempotency/request-hash";
import { runIdempotent } from "@/infrastructure/idempotency/run-idempotent";
import { withTransaction, type Transaction } from "@/infrastructure/transactions/with-transaction";
import { writeAuditEvent } from "@/modules/auditing/write-audit-event";
import { settleImages } from "@/modules/files/attachments";
import { requireUser, type Actor } from "@/modules/permissions/authorize";
import { holdsOnItem, requireItemPermission, type AuthorizedItem } from "@/modules/permissions/item-access";
import {
  CONTENT_SCHEMA,
  ContentError,
  mentionedUserIds,
  readRichText,
  type RichText,
} from "@/modules/work-items/content";
import { refreshCommentEntry } from "@/modules/search/entries";
import { touchItem } from "@/modules/work-items/touch-item";
import { announceComment } from "@/modules/notifications/notification-events";
import { newlyMentioned } from "@/modules/notifications/notification-rules";
import { autoWatch } from "@/modules/notifications/watching";

import {
  MAX_COMMENTS_PER_ITEM,
  MAX_EMOJI_LENGTH,
  MAX_EMOJI_PER_COMMENT,
  MAX_REPLIES_PER_THREAD,
  mayDeleteComment,
  mayEditComment,
  parseCommentBody,
  threadFor,
  threadLimit,
  type CommentOrder,
} from "./comment-rules";
import { isKnownEmoji } from "./emoji";

// Comments on work items (9.1, 9.2, Phase 12 D1 to D9). Rights come only from the item, through the
// permissions module. Missing, deleted and hidden comments, and comments of hidden items, are all
// not found. Comment text never reaches audit, logs, the outbox or history.

export type ShownReaction = { emoji: string; count: number; names: string[]; mine: boolean };

export type ShownComment = {
  id: string;
  threadId: string | null;
  author: { id: string; name: string; photo: string | null };
  /** Null once deleted (D5). */
  body: RichText | null;
  createdAt: Date;
  editedAt: Date | null;
  version: number;
  mayEdit: boolean;
  mayDelete: boolean;
  reactions: ShownReaction[];
};

export type ShownThread = ShownComment & { replies: ShownComment[] };

export type CommentListing = {
  threads: ShownThread[];
  /** Threads that can be shown, deleted ones without replies left out. */
  total: number;
  limit: number;
  order: CommentOrder;
  /** Current names of people the comments mention (D6). */
  mentionNames: Record<string, string>;
  mayComment: boolean;
};

function contentRefused(error: unknown): never {
  if (error instanceof ContentError) throw new AppError("validation_failed", { cause: error });
  throw error;
}

/** A comment of an item the reader can view, by its ID: missing and deleted ones are not found. */
async function requireComment(
  tx: Transaction,
  actor: Actor | null,
  commentId: string,
): Promise<{ authorized: AuthorizedItem; comment: typeof itemComments.$inferSelect }> {
  const user = await requireUser(tx, actor);
  const [found] = await tx
    .select({ itemId: itemComments.itemId })
    .from(itemComments)
    .where(
      and(
        eq(itemComments.id, commentId),
        eq(itemComments.organizationId, user.organizationId),
        isNull(itemComments.deletedAt),
      ),
    );
  if (!found) throw new AppError("not_found");
  const authorized = await requireItemPermission(tx, actor, { id: found.itemId }, "project.browse", { lock: true });
  const [comment] = await tx
    .select()
    .from(itemComments)
    .where(and(eq(itemComments.id, commentId), isNull(itemComments.deletedAt)))
    .for("update");
  if (!comment || comment.itemId !== authorized.item.id) throw new AppError("not_found");
  return { authorized, comment };
}

/** Images show only this item's attachments (Phase 11 D17), as in descriptions. */
async function settleBody(tx: Transaction, authorized: AuthorizedItem, body: RichText) {
  const settled = await settleImages(
    tx,
    { item: authorized.item, userId: authorized.user.id, permissions: authorized.permissions },
    body,
  );
  return { doc: settled.doc, leftOut: settled.leftOut };
}

export type CommentSaveResult = { commentId: string; imagesLeftOut?: number };

const addInput = z.strictObject({
  itemId: z.uuid(),
  /** Any comment of the thread to reply in, or null for a new thread (D2). */
  replyToId: z.uuid().nullable(),
  body: z.unknown(),
  requestKey: z.string().min(1).max(200),
});

/**
 * Adds a comment, or a reply in a thread, for anyone with "comment" (9.1, D2, D3). The form's key
 * makes a retry safe (D9). Images need "attach files", as in the description.
 */
export async function addComment(
  database: Database,
  actor: Actor | null,
  input: z.input<typeof addInput>,
): Promise<CommentSaveResult> {
  const { requestKey, ...request } = addInput.parse(input);
  return withTransaction(database, async (tx) => {
    const user = await requireUser(tx, actor);
    let authorized: AuthorizedItem | undefined;
    let leftOut = 0;
    const { commentId } = await runIdempotent(tx, {
      organizationId: user.organizationId,
      actorUserId: user.id,
      operation: "comments.add",
      key: requestKey,
      input: request as unknown as JsonValue,
      authorize: async () => {
        authorized = await requireItemPermission(tx, actor, { id: request.itemId }, "items.comment", {
          lock: true,
        });
      },
      execute: async () => {
        const { item } = authorized!;
        // The thread first, so a reply to a hidden or missing comment is not found, whatever it says.
        let threadId: string | null = null;
        if (request.replyToId) {
          const [target] = await tx
            .select({ id: itemComments.id, threadId: itemComments.threadId })
            .from(itemComments)
            .where(and(eq(itemComments.id, request.replyToId), eq(itemComments.itemId, item.id)));
          if (!target) throw new AppError("not_found");
          threadId = threadFor(target);
        }
        let body: RichText;
        try {
          body = parseCommentBody(request.body);
        } catch (error) {
          contentRefused(error);
        }
        // The item row is locked, so counts can't race (D8).
        const [{ total }] = await tx
          .select({ total: count() })
          .from(itemComments)
          .where(eq(itemComments.itemId, item.id));
        if (total >= MAX_COMMENTS_PER_ITEM) throw new AppError("validation_failed");
        if (threadId) {
          const [{ replies }] = await tx
            .select({ replies: count() })
            .from(itemComments)
            .where(eq(itemComments.threadId, threadId));
          if (replies >= MAX_REPLIES_PER_THREAD) throw new AppError("validation_failed");
        }
        const settled = await settleBody(tx, authorized!, body);
        leftOut = settled.leftOut;
        if (!settled.doc || settled.doc.content.length === 0) throw new AppError("validation_failed");
        const [comment] = await tx
          .insert(itemComments)
          .values({
            organizationId: item.organizationId,
            projectId: item.projectId,
            itemId: item.id,
            threadId,
            authorUserId: user.id,
            body: settled.doc,
            bodySchema: CONTENT_SCHEMA,
          })
          .returning({ id: itemComments.id });
        await refreshCommentEntry(tx, comment.id);
        await touchItem(tx, item);
        // The author watches the item, and watchers and mentioned people hear of it after commit
        // (11.1, 11.2, Phase 13 D2, D8). IDs only.
        await autoWatch(tx, item, [user.id]);
        await announceComment(tx, item, {
          commentId: comment.id,
          mentioned: newlyMentioned(null, settled.doc),
          edited: false,
        });
        return { commentId: comment.id };
      },
    });
    return { commentId, ...(leftOut > 0 && { imagesLeftOut: leftOut }) };
  });
}

export type CommentEditResult =
  | { outcome: "saved"; imagesLeftOut?: number }
  | { outcome: "conflict"; current: RichText; version: number };

/**
 * Saves a new body for the author's own comment, marked edited (9.2, D4). Earlier text isn't kept.
 * A save over a newer one is refused with the current text.
 */
export async function editComment(
  database: Database,
  actor: Actor | null,
  input: { commentId: string; version: number; body: unknown },
): Promise<CommentEditResult> {
  return withTransaction(database, async (tx) => {
    const { authorized, comment } = await requireComment(tx, actor, input.commentId);
    if (!mayEditComment(authorized.permissions, authorized.user.id, comment.authorUserId)) {
      throw new AppError("forbidden");
    }
    const current = readRichText(comment.bodySchema, comment.body)!;
    if (comment.version !== input.version) return { outcome: "conflict", current, version: comment.version };
    let body: RichText;
    try {
      body = parseCommentBody(input.body);
    } catch (error) {
      contentRefused(error);
    }
    const settled = await settleBody(tx, authorized, body);
    if (!settled.doc || settled.doc.content.length === 0) throw new AppError("validation_failed");
    await tx
      .update(itemComments)
      .set({
        body: settled.doc,
        bodySchema: CONTENT_SCHEMA,
        editedAt: sql`now()`,
        version: sql`${itemComments.version} + 1`,
      })
      .where(eq(itemComments.id, comment.id));
    await refreshCommentEntry(tx, comment.id);
    await touchItem(tx, authorized.item);
    // Only people newly mentioned by the edit are told (Phase 13 D8).
    await announceComment(tx, authorized.item, {
      commentId: comment.id,
      mentioned: newlyMentioned(current, settled.doc),
      edited: true,
    });
    return { outcome: "saved", ...(settled.leftOut > 0 && { imagesLeftOut: settled.leftOut }) };
  });
}

/**
 * Deletes a comment (9.2, D5): its text is cleared and the row kept, so replies stay. The author may
 * delete their own while they may comment; a project admin may delete any, which is audited without
 * the text. Its reactions go with it; images it showed stay on the item.
 */
export async function deleteComment(
  database: Database,
  actor: Actor | null,
  input: { commentId: string },
): Promise<void> {
  await withTransaction(database, async (tx) => {
    const { authorized, comment } = await requireComment(tx, actor, input.commentId);
    const { user, item, project, permissions } = authorized;
    if (!mayDeleteComment(permissions, user.id, comment.authorUserId)) throw new AppError("forbidden");
    await tx
      .update(itemComments)
      .set({ body: null, bodySchema: null, deletedAt: sql`now()`, deletedByUserId: user.id })
      .where(eq(itemComments.id, comment.id));
    await tx.delete(commentReactions).where(eq(commentReactions.commentId, comment.id));
    await refreshCommentEntry(tx, comment.id);
    if (comment.authorUserId !== user.id) {
      await writeAuditEvent(tx, {
        organizationId: item.organizationId,
        event: "comments.deleted-by-admin",
        actor: { type: "user", userId: user.id },
        target: { type: "comment", id: comment.id },
        details: { itemId: item.id, authorUserId: comment.authorUserId },
        sbuId: project.sbuId,
        requestId: actor?.requestId,
      });
    }
    await touchItem(tx, item);
  });
}

const reactionInput = z.strictObject({
  commentId: z.uuid(),
  emoji: z.string().min(1).max(MAX_EMOJI_LENGTH),
  on: z.boolean(),
});

/**
 * Adds or removes the actor's own reaction on a comment, for anyone who may comment (D7). Doing it
 * twice changes nothing more. Not in history or audit, and nobody is told; open screens refresh.
 */
export async function setReaction(
  database: Database,
  actor: Actor | null,
  input: z.input<typeof reactionInput>,
): Promise<void> {
  const { commentId, emoji, on } = reactionInput.parse(input);
  await withTransaction(database, async (tx) => {
    const { authorized, comment } = await requireComment(tx, actor, commentId);
    const { user, item, permissions } = authorized;
    if (!permissions.has("items.comment")) throw new AppError("forbidden");
    if (!(await isKnownEmoji(emoji))) throw new AppError("validation_failed");
    const mine = and(
      eq(commentReactions.commentId, comment.id),
      eq(commentReactions.userId, user.id),
      eq(commentReactions.emoji, emoji),
    );
    if (!on) {
      const removed = await tx.delete(commentReactions).where(mine).returning({ id: commentReactions.id });
      if (removed.length > 0) await touchItem(tx, item, { updated: false });
      return;
    }
    // The comment row is locked, so the count can't race.
    const [{ kinds, has }] = await tx
      .select({
        kinds: countDistinct(commentReactions.emoji),
        has: sql<boolean>`coalesce(bool_or(${commentReactions.emoji} = ${emoji}), false)`,
      })
      .from(commentReactions)
      .where(eq(commentReactions.commentId, comment.id));
    if (!has && kinds >= MAX_EMOJI_PER_COMMENT) throw new AppError("validation_failed");
    const added = await tx
      .insert(commentReactions)
      .values({ organizationId: item.organizationId, commentId: comment.id, userId: user.id, emoji })
      .onConflictDoNothing()
      .returning({ id: commentReactions.id });
    if (added.length > 0) await touchItem(tx, item, { updated: false });
  });
}

const author = alias(users, "author");

/** Top-level comments that show: not deleted, or deleted with a reply still there (D5). */
function shownThreads(itemId: string): SQL {
  return and(
    eq(itemComments.itemId, itemId),
    isNull(itemComments.threadId),
    or(
      isNull(itemComments.deletedAt),
      sql`exists (select 1 from ${itemComments} r where r.thread_id = ${itemComments.id} and r.deleted_at is null)`,
    ),
  )!;
}

async function namesOf(tx: Transaction, organizationId: string, ids: readonly string[]) {
  if (ids.length === 0) return {};
  const rows = await tx
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(and(inArray(users.id, [...new Set(ids)]), eq(users.organizationId, organizationId)));
  return Object.fromEntries(rows.map((row) => [row.id, row.name])) as Record<string, string>;
}

/**
 * An item's comment threads with their replies and reactions, for anyone who can view it (9.1, D8):
 * `limit` threads, newest or oldest first; replies oldest first. Deleted replies are left out.
 */
export async function listComments(
  database: Database,
  actor: Actor | null,
  input: { itemId: string; limit?: number; order?: CommentOrder },
): Promise<CommentListing> {
  return withTransaction(database, async (tx) => {
    const { user, item, permissions } = await requireItemPermission(tx, actor, { id: input.itemId }, "project.browse");
    return readComments(tx, { user, item, permissions }, input);
  });
}

/** The listing, for a read that has already checked the reader may view the item. */
export async function readComments(
  tx: Transaction,
  reader: Pick<AuthorizedItem, "user" | "item" | "permissions">,
  input: { limit?: number; order?: CommentOrder },
): Promise<CommentListing> {
  const { user, item, permissions } = reader;
  const limit = threadLimit(input.limit);
  const order = input.order ?? "newest";
  const columns = {
    id: itemComments.id,
    threadId: itemComments.threadId,
    authorId: itemComments.authorUserId,
    authorName: author.name,
    body: itemComments.body,
    bodySchema: itemComments.bodySchema,
    createdAt: itemComments.createdAt,
    editedAt: itemComments.editedAt,
    version: itemComments.version,
  };
  const [{ total }] = await tx.select({ total: count() }).from(itemComments).where(shownThreads(item.id));
  const sort = order === "newest" ? [desc(itemComments.createdAt), desc(itemComments.id)] : [asc(itemComments.createdAt), asc(itemComments.id)];
  const tops = await tx
    .select(columns)
    .from(itemComments)
    .innerJoin(author, eq(author.id, itemComments.authorUserId))
    .where(shownThreads(item.id))
    .orderBy(...sort)
    .limit(limit);
  const topIds = tops.map((row) => row.id);
  const replies =
    topIds.length === 0
      ? []
      : await tx
          .select(columns)
          .from(itemComments)
          .innerJoin(author, eq(author.id, itemComments.authorUserId))
          .where(and(inArray(itemComments.threadId, topIds), isNull(itemComments.deletedAt)))
          .orderBy(asc(itemComments.createdAt), asc(itemComments.id));
  const ids = [...topIds, ...replies.map((row) => row.id)];
  const reactionRows =
    ids.length === 0
      ? []
      : await tx
          .select({
            commentId: commentReactions.commentId,
            emoji: commentReactions.emoji,
            userId: commentReactions.userId,
            name: users.name,
          })
          .from(commentReactions)
          .innerJoin(users, eq(users.id, commentReactions.userId))
          .where(inArray(commentReactions.commentId, ids))
          .orderBy(asc(commentReactions.createdAt), asc(commentReactions.id));
  const reactions = new Map<string, ShownReaction[]>();
  for (const row of reactionRows) {
    const list = reactions.get(row.commentId) ?? [];
    let shown = list.find((reaction) => reaction.emoji === row.emoji);
    if (!shown) {
      shown = { emoji: row.emoji, count: 0, names: [], mine: false };
      list.push(shown);
    }
    shown.count += 1;
    shown.names.push(row.name);
    if (row.userId === user.id) shown.mine = true;
    reactions.set(row.commentId, list);
  }
  const photos = await photosOf(tx, [...tops, ...replies].map((row) => row.authorId));
  const show = (row: (typeof tops)[number]): ShownComment => ({
    id: row.id,
    threadId: row.threadId,
    author: { id: row.authorId, name: row.authorName, photo: photos[row.authorId] ?? null },
    body: readRichText(row.bodySchema, row.body),
    createdAt: row.createdAt,
    editedAt: row.editedAt,
    version: row.version,
    mayEdit: row.body !== null && mayEditComment(permissions, user.id, row.authorId),
    mayDelete: row.body !== null && mayDeleteComment(permissions, user.id, row.authorId),
    reactions: reactions.get(row.id) ?? [],
  });
  const shownReplies = replies.map(show);
  const threads = tops.map((row) => ({
    ...show(row),
    replies: shownReplies.filter((reply) => reply.threadId === row.id),
  }));
  const bodies = [...threads, ...shownReplies].map((comment) => comment.body);
  return {
    threads,
    total,
    limit,
    order,
    mentionNames: await namesOf(tx, item.organizationId, bodies.flatMap((body) => mentionedUserIds(body))),
    mayComment: permissions.has("items.comment"),
  };
}

/** The attachments comments' images show, so removing one used there warns first (Phase 11 D23). */
export async function commentImageBodies(tx: Transaction, itemId: string): Promise<RichText[]> {
  const rows = await tx
    .select({ body: itemComments.body, bodySchema: itemComments.bodySchema })
    .from(itemComments)
    .where(
      and(
        eq(itemComments.itemId, itemId),
        isNull(itemComments.deletedAt),
        sql`${itemComments.body}::text like '%"image"%'`,
      ),
    );
  return rows.flatMap((row) => {
    const doc = readRichText(row.bodySchema, row.body);
    return doc ? [doc] : [];
  });
}

/** A `like` pattern for a name search, or null when it is too short. */
function searchPattern(query: string): string | null {
  const text = query.trim();
  if ([...text].length < 2) return null;
  return `%${text.toLowerCase().replace(/[\\%_]/g, "\\$&")}%`;
}

/**
 * People to mention in a comment (D6): for anyone who may comment, active people who can view this
 * item, by name. Name only, at most 10.
 */
export async function findCommentPeople(
  database: Database,
  actor: Actor | null,
  input: { itemId: string; query: string },
): Promise<{ id: string; name: string }[]> {
  return withTransaction(database, async (tx) => {
    const { item } = await requireItemPermission(tx, actor, { id: input.itemId }, "items.comment");
    const pattern = searchPattern(input.query);
    if (!pattern) return [];
    return tx
      .select({ id: users.id, name: users.name })
      .from(users)
      .where(
        and(
          eq(users.organizationId, item.organizationId),
          eq(users.status, "active"),
          sql`lower(${users.name}) like ${pattern}`,
          holdsOnItem(sql`${users.id}`, item.id, "project.browse"),
        ),
      )
      .orderBy(asc(sql`lower(${users.name})`), asc(users.id))
      .limit(10);
  });
}
