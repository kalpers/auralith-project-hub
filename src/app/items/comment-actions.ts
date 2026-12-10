"use server";

import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { z } from "zod";

import { getDatabase } from "@/db";
import { runCall } from "@/http/run-action";
import { COMMENT_ORDERS, ORDER_COOKIE } from "@/modules/comments/comment-rules";
import {
  addComment,
  deleteComment,
  editComment,
  findCommentPeople,
  setReaction,
  type CommentEditResult,
  type CommentSaveResult,
} from "@/modules/comments/comments";

const uuid = z.uuid();

function refresh(): void {
  revalidatePath("/", "layout");
}

const commentMessages = {
  validation_failed:
    "This comment can't be saved. It may be empty or too long, or the item has as many comments as it can hold.",
  not_found: "This comment was deleted, or you can no longer see the item.",
  forbidden: "You can't comment here.",
};

/** Adds a comment or a reply (9.1, Phase 12 D2). The form's key makes a retry safe (D9). */
export async function addCommentAction(input: {
  itemId: string;
  replyToId: string | null;
  body: unknown;
  requestKey: string;
}) {
  return runCall<CommentSaveResult>(async (actor) => {
    const result = await addComment(getDatabase(), actor, {
      itemId: uuid.parse(input.itemId),
      replyToId: input.replyToId === null ? null : uuid.parse(input.replyToId),
      body: input.body,
      requestKey: z.string().min(1).max(200).parse(input.requestKey),
    });
    refresh();
    return result;
  }, commentMessages, { person: "comment" });
}

/** Saves the author's edit; a newer save elsewhere returns the current text (D4). */
export async function editCommentAction(input: { commentId: string; version: number; body: unknown }) {
  return runCall<CommentEditResult>(async (actor) => {
    const result = await editComment(getDatabase(), actor, {
      commentId: uuid.parse(input.commentId),
      version: z.number().int().positive().parse(input.version),
      body: input.body,
    });
    if (result.outcome === "saved") refresh();
    return result;
  }, commentMessages);
}

/** Deletes a comment, the author's own or as a project admin (9.2, D5). */
export async function deleteCommentAction(input: { commentId: string }) {
  return runCall(
    async (actor) => {
      await deleteComment(getDatabase(), actor, { commentId: uuid.parse(input.commentId) });
      refresh();
      return { deleted: true };
    },
    { ...commentMessages, forbidden: "You can delete only your own comments, unless you administer the project." },
  );
}

/** Adds or removes the person's own reaction (D7). */
export async function setReactionAction(input: { commentId: string; emoji: string; on: boolean }) {
  return runCall(
    async (actor) => {
      await setReaction(getDatabase(), actor, {
        commentId: uuid.parse(input.commentId),
        emoji: String(input.emoji),
        on: input.on === true,
      });
      refresh();
      return { done: true };
    },
    {
      ...commentMessages,
      validation_failed: "This reaction can't be added. A comment holds at most 20 different emoji.",
    },
  );
}

/** People who can view the item, for mentions in a comment (D6). */
export async function findCommentPeopleAction(input: { itemId: string; query: string }) {
  return runCall((actor) =>
    findCommentPeople(getDatabase(), actor, {
      itemId: uuid.parse(input.itemId),
      query: z.string().max(100).parse(input.query),
    }),
  );
}

/** Keeps the person's chosen comment order in their browser (D8). */
export async function setCommentOrderAction(input: { order: string }) {
  return runCall(async () => {
    const order = z.enum(COMMENT_ORDERS).parse(input.order);
    (await cookies()).set(ORDER_COOKIE, order, {
      path: "/",
      sameSite: "lax",
      httpOnly: true,
      maxAge: 60 * 60 * 24 * 365,
    });
    refresh();
    return { order };
  });
}
