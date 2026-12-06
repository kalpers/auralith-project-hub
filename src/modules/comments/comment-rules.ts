import type { ProjectPermission } from "@/modules/permissions/project-permissions";
import { ContentError, parseRichText, type RichText } from "@/modules/work-items/content";

/**
 * Comment rules that need no database (9.1, 9.2, Phase 12 D1 to D8). Limits from the Knowledge
 * Hub's comments, adapted to items.
 */

/** A comment's stored JSON, at most (D1). Descriptions allow 256 KB. */
export const MAX_COMMENT_BYTES = 64 * 1024;
/** Comments on one item and replies in one thread, deleted ones counted (D8). */
export const MAX_COMMENTS_PER_ITEM = 2000;
export const MAX_REPLIES_PER_THREAD = 500;
/** Threads shown at once, and how many more "Show more" adds (D8). */
export const THREAD_PAGE = 20;
export const MAX_THREADS_SHOWN = 2000;
/** Different emoji on one comment (D7). */
export const MAX_EMOJI_PER_COMMENT = 20;
export const MAX_EMOJI_LENGTH = 32;
/** Common reactions, offered first (D7). Any emoji from the list can be found by name. */
export const QUICK_REACTIONS = ["👍", "❤️", "🎉", "😄", "👀", "✅"] as const;

export const COMMENT_ORDERS = ["newest", "oldest"] as const;
export type CommentOrder = (typeof COMMENT_ORDERS)[number];
/** Where the browser keeps the chosen order (D8). */
export const ORDER_COOKIE = "auralith_projects_comment_order";

/**
 * A comment's body (D1): rich text schema version 2, within 64 KB, and not empty. Throws
 * ContentError otherwise.
 */
export function parseCommentBody(input: unknown): RichText {
  let size: number;
  try {
    size = Buffer.byteLength(JSON.stringify(input) ?? "", "utf8");
  } catch {
    throw new ContentError("not JSON");
  }
  if (size > MAX_COMMENT_BYTES) throw new ContentError("comment too large");
  const doc = parseRichText(input);
  if (!doc) throw new ContentError("empty comment");
  return doc;
}

/** The thread a new comment joins (D2): a reply's thread is its top-level comment's. */
export function threadFor(target: { id: string; threadId: string | null } | null): string | null {
  if (!target) return null;
  return target.threadId ?? target.id;
}

/** Edit (D3, D4): the author, while they may comment. */
export function mayEditComment(
  permissions: ReadonlySet<ProjectPermission>,
  userId: string,
  authorUserId: string,
): boolean {
  return authorUserId === userId && permissions.has("items.comment");
}

/** Delete (D3, D5): the author while they may comment, or a project admin. */
export function mayDeleteComment(
  permissions: ReadonlySet<ProjectPermission>,
  userId: string,
  authorUserId: string,
): boolean {
  return permissions.has("project.administer") || mayEditComment(permissions, userId, authorUserId);
}

/** How many threads to show: 20 by default, in steps the screen asks for, at most 2,000. */
export function threadLimit(asked: number | undefined): number {
  if (asked === undefined || !Number.isInteger(asked) || asked < THREAD_PAGE) return THREAD_PAGE;
  return Math.min(asked, MAX_THREADS_SHOWN);
}

export function parseCommentOrder(value: string | undefined): CommentOrder {
  return value === "oldest" ? "oldest" : "newest";
}
