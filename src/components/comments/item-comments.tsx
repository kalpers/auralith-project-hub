"use client";

import type { JSONContent } from "@tiptap/core";
import { MessageSquareReply, Pencil, SmilePlus, Trash2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState } from "react";

import {
  addCommentAction,
  deleteCommentAction,
  editCommentAction,
  findCommentPeopleAction,
  setCommentOrderAction,
  setReactionAction,
} from "@/app/items/comment-actions";
import { QUICK_REACTIONS, THREAD_PAGE, type CommentOrder } from "@/modules/comments/comment-rules";
import type { CommentListing, ShownComment, ShownReaction, ShownThread } from "@/modules/comments/comments";
import type { RichText as Document } from "@/modules/work-items/content";

import { Avatar } from "../avatar";
import { DateText, formatTime } from "../dates";
import { isEmptyDoc, RichTextEditor, type ImageUploads } from "../editor/rich-text-editor";
import { loadEmoji, searchEmoji } from "../editor/emoji";
import { buttonClass, Empty, inputClass } from "../fields";
import { FieldMessage, leftOutMessage, type Message } from "../item-fields";
import { RichText } from "../rich-text";
import { newRequestKey } from "@/components/request-key";

type Context = {
  itemId: string;
  projectId: string;
  names: Record<string, string>;
  uploads?: ImageUploads;
  mayComment: boolean;
};

const findPeople = (itemId: string) => async (query: string) => {
  const result = await findCommentPeopleAction({ itemId, query });
  return result.ok ? result.value : [];
};

/** A reply to a reply starts by mentioning the person replied to (D2). */
function mentionDoc(person: { id: string; name: string }): Document {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "mention", attrs: { id: person.id } }, { type: "text", text: " " }] }],
  };
}

/**
 * Writes a new comment or a reply (9.1, D1, D2). What is typed survives the item being read again
 * while writing (D20); the box empties only after a save. The key makes a retry safe (D9).
 */
function CommentComposer({
  context,
  replyTo,
  start,
  label,
  onDone,
  onCancel,
}: {
  context: Context;
  replyTo: string | null;
  start?: Document;
  label: string;
  onDone?: () => void;
  onCancel?: () => void;
}) {
  const router = useRouter();
  const [draft, setDraft] = useState<JSONContent | null>(null);
  const [round, setRound] = useState(0);
  const [requestKey, setRequestKey] = useState(() => newRequestKey());
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<Message>(null);
  const empty = draft === null ? !start : isEmptyDoc(draft);

  const submit = async () => {
    const body = draft ?? start ?? null;
    if (!body || empty) {
      setMessage({ kind: "error", text: "Write something first." });
      return;
    }
    setPending(true);
    try {
      const result = await addCommentAction({ itemId: context.itemId, replyToId: replyTo, body, requestKey });
      if (!result.ok) {
        setMessage({ kind: "error", text: result.message });
        return;
      }
      setMessage(leftOutMessage(result.value.imagesLeftOut));
      setDraft(null);
      setRound((value) => value + 1);
      setRequestKey(newRequestKey());
      router.refresh();
      onDone?.();
    } finally {
      setPending(false);
    }
  };

  return (
    <div className="mt-2">
      <RichTextEditor
        key={round}
        initial={start ?? null}
        names={context.names}
        projectId={context.projectId}
        label={label}
        onChange={setDraft}
        uploads={context.uploads}
        findPeople={findPeople(context.itemId)}
      />
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" disabled={pending} onClick={() => void submit()} className={buttonClass("primary")}>
          {replyTo ? "Reply" : "Comment"}
        </button>
        {onCancel && (
          <button type="button" disabled={pending} onClick={onCancel} className={buttonClass("secondary")}>
            Cancel
          </button>
        )}
      </div>
      <FieldMessage message={message} />
    </div>
  );
}

/** A person's reactions on a comment, and the picker (D7), as in the Knowledge Hub. */
function Reactions({
  commentId,
  reactions,
  mayReact,
  label,
}: {
  commentId: string;
  reactions: ShownReaction[];
  mayReact: boolean;
  label: string;
}) {
  const router = useRouter();
  const [choosing, setChoosing] = useState(false);
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<{ character: string; label: string }[]>([]);
  const [message, setMessage] = useState<Message>(null);
  const findId = useId();

  useEffect(() => {
    if (query.trim().length < 2) return;
    let current = true;
    void loadEmoji().then((all) => {
      if (current) setFound(searchEmoji(all, query, 8));
    });
    return () => {
      current = false;
    };
  }, [query]);

  const toggle = async (emoji: string, on: boolean) => {
    setMessage(null);
    const result = await setReactionAction({ commentId, emoji, on });
    if (!result.ok) setMessage({ kind: "error", text: result.message });
    else router.refresh();
  };

  if (reactions.length === 0 && !mayReact) return null;
  return (
    <div className="mt-1">
      <ul aria-label={`Reactions to ${label}`} className="flex flex-wrap items-center gap-1">
        {reactions.map((reaction) => (
          <li key={reaction.emoji}>
            <button
              type="button"
              aria-pressed={reaction.mine}
              disabled={!mayReact}
              title={reaction.names.join(", ")}
              aria-label={`${reaction.emoji} ${reaction.count}, from ${reaction.names.join(", ")}`}
              onClick={() => void toggle(reaction.emoji, !reaction.mine)}
              className={`min-h-8 rounded-full border px-2 text-sm ${
                reaction.mine ? "border-accent bg-accent-soft" : "border-line hover:bg-hover"
              }`}
            >
              {reaction.emoji} {reaction.count}
            </button>
          </li>
        ))}
        {mayReact && (
          <li>
            <button
              type="button"
              aria-expanded={choosing}
              aria-label={`React to ${label}`}
              title="React"
              onClick={() => setChoosing(!choosing)}
              className="inline-flex size-8 items-center justify-center rounded-full text-muted hover:bg-hover hover:text-fg"
            >
              <SmilePlus aria-hidden size={16} />
            </button>
          </li>
        )}
      </ul>
      {choosing && (
        <div role="group" aria-label="Choose a reaction" className="mt-1 flex flex-wrap items-center gap-1">
          {QUICK_REACTIONS.map((emoji) => (
            <button
              key={emoji}
              type="button"
              className="min-h-8 rounded-md border border-line px-2 hover:bg-hover"
              aria-label={`React with ${emoji}`}
              onClick={() => {
                setChoosing(false);
                void toggle(emoji, true);
              }}
            >
              {emoji}
            </button>
          ))}
          <label htmlFor={findId} className="sr-only">
            Find an emoji
          </label>
          <input
            id={findId}
            autoComplete="off"
            placeholder="Find an emoji"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className={`w-40 py-1 text-sm ${inputClass}`}
          />
          {query.trim().length >= 2 &&
            found.map(({ character, label: name }) => (
              <button
                key={character}
                type="button"
                className="min-h-8 rounded-md border border-line px-2 hover:bg-hover"
                aria-label={`React with ${name}`}
                onClick={() => {
                  setChoosing(false);
                  setQuery("");
                  void toggle(character, true);
                }}
              >
                {character}
              </button>
            ))}
        </div>
      )}
      <FieldMessage message={message} />
    </div>
  );
}

const EDIT_CONFLICT =
  "You changed this comment somewhere else, so this edit wasn't saved. Save again to replace it, or cancel to keep the other.";

/** One comment: its text, Edited mark, reactions, and the author's or an admin's actions (D3 to D5). */
function CommentView({
  context,
  comment,
  onReply,
}: {
  context: Context;
  comment: ShownComment;
  onReply?: () => void;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState<{ version: number; start: Document } | null>(null);
  const [draft, setDraft] = useState<JSONContent | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<Message>(null);
  const label = `comment by ${comment.author.name}`;

  if (!comment.body) {
    return (
      <article aria-label="Deleted comment" className="py-2 text-sm text-muted italic">
        This comment was deleted.
      </article>
    );
  }

  const save = async () => {
    if (!editing) return;
    const body = draft ?? editing.start;
    if (isEmptyDoc(body as JSONContent)) {
      setMessage({ kind: "error", text: "A comment can't be empty. Delete it instead." });
      return;
    }
    setPending(true);
    try {
      const result = await editCommentAction({ commentId: comment.id, version: editing.version, body });
      if (!result.ok) {
        setMessage({ kind: "error", text: result.message });
        return;
      }
      if (result.value.outcome === "conflict") {
        setEditing({ ...editing, version: result.value.version });
        setMessage({ kind: "conflict", text: EDIT_CONFLICT });
        return;
      }
      setEditing(null);
      setMessage(leftOutMessage(result.value.imagesLeftOut));
      router.refresh();
    } finally {
      setPending(false);
    }
  };

  const remove = async () => {
    setPending(true);
    try {
      const result = await deleteCommentAction({ commentId: comment.id });
      if (!result.ok) setMessage({ kind: "error", text: result.message });
      else router.refresh();
    } finally {
      setPending(false);
      setConfirming(false);
    }
  };

  return (
    <article id={`comment-${comment.id}`} aria-label={`Comment by ${comment.author.name}`} className="scroll-mt-20 py-2">
      <p className="text-sm">
        <span className="inline-flex items-center gap-1.5 align-middle">
          <Avatar name={comment.author.name} size={20} photo={comment.author.photo} />
          <Link href={`/people/${comment.author.id}`} className="inline-flex min-h-8 items-center font-medium hover:underline">
            {comment.author.name}
          </Link>
        </span>{" "}
        <span className="text-xs text-muted">
          <DateText value={comment.createdAt} time />
          {comment.editedAt && (
            <span title={`Edited ${formatTime(new Date(comment.editedAt))}`}> · Edited</span>
          )}
        </span>
      </p>
      {editing ? (
        <div className="mt-1">
          <RichTextEditor
            initial={editing.start}
            names={context.names}
            projectId={context.projectId}
            label="Edit comment"
            onChange={setDraft}
            uploads={context.uploads}
            findPeople={findPeople(context.itemId)}
          />
          <div className="mt-2 flex gap-2">
            <button type="button" disabled={pending} onClick={() => void save()} className={buttonClass("primary")}>
              Save
            </button>
            <button
              type="button"
              disabled={pending}
              onClick={() => {
                setEditing(null);
                setMessage(null);
              }}
              className={buttonClass("secondary")}
            >
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <div className="mt-1">
          <RichText doc={comment.body} names={context.names} label={`Comment by ${comment.author.name}`} />
        </div>
      )}
      <div className="flex flex-wrap items-start gap-x-2">
        <Reactions commentId={comment.id} reactions={comment.reactions} mayReact={context.mayComment} label={label} />
        {!editing && (
          <div className="mt-1 flex flex-wrap gap-1">
            {onReply && context.mayComment && (
              <button type="button" onClick={onReply} className={buttonClass("quiet", "min-h-8 px-2")}>
                <MessageSquareReply aria-hidden size={14} />
                Reply
              </button>
            )}
            {comment.mayEdit && (
              <button
                type="button"
                aria-label={`Edit ${label}`}
                onClick={() => {
                  setDraft(null);
                  setMessage(null);
                  setEditing({ version: comment.version, start: comment.body! });
                }}
                className={buttonClass("quiet", "min-h-8 px-2")}
              >
                <Pencil aria-hidden size={14} />
                Edit
              </button>
            )}
            {comment.mayDelete && !confirming && (
              <button
                type="button"
                aria-label={`Delete ${label}`}
                onClick={() => setConfirming(true)}
                className={buttonClass("quiet", "min-h-8 px-2")}
              >
                <Trash2 aria-hidden size={14} />
                Delete
              </button>
            )}
          </div>
        )}
      </div>
      {confirming && (
        <div role="alertdialog" aria-label="Delete this comment?" className="mt-2 rounded-md border border-danger bg-danger-soft px-3 py-2 text-sm">
          <p>Delete this comment? Its text is removed for everyone. Replies stay.</p>
          <div className="mt-2 flex gap-2">
            <button type="button" disabled={pending} onClick={() => void remove()} className={buttonClass("danger")}>
              Delete comment
            </button>
            <button type="button" disabled={pending} onClick={() => setConfirming(false)} className={buttonClass("secondary")}>
              Cancel
            </button>
          </div>
        </div>
      )}
      <FieldMessage message={message} />
    </article>
  );
}

/** A top-level comment, its replies and the reply box (D2). */
export function CommentThread({ context, thread }: { context: Context; thread: ShownThread }) {
  const [replying, setReplying] = useState<{ start?: Document } | null>(null);
  return (
    <li className="px-3 py-1">
      <CommentView context={context} comment={thread} onReply={thread.body ? () => setReplying({}) : undefined} />
      {(thread.replies.length > 0 || replying) && (
        <ul aria-label={`Replies to ${thread.author.name}`} className="ml-4 border-l-2 border-line pl-3">
          {thread.replies.map((reply) => (
            <li key={reply.id}>
              <CommentView
                context={context}
                comment={reply}
                onReply={() => setReplying({ start: mentionDoc(reply.author) })}
              />
            </li>
          ))}
        </ul>
      )}
      {replying && (
        <div className="ml-4 pl-3">
          <CommentComposer
            key={replying.start ? JSON.stringify(replying.start) : "reply"}
            context={context}
            replyTo={thread.id}
            start={replying.start}
            label={`Reply to ${thread.author.name}`}
            onDone={() => setReplying(null)}
            onCancel={() => setReplying(null)}
          />
        </div>
      )}
    </li>
  );
}

/** The Comments tab (9.1, D8): the new comment box, the order choice and the threads. */
export function ItemComments({
  itemId,
  projectId,
  listing,
  uploads,
  showMoreHref,
}: {
  itemId: string;
  projectId: string;
  listing: CommentListing;
  uploads?: ImageUploads;
  showMoreHref: string;
}) {
  const router = useRouter();
  const context: Context = {
    itemId,
    projectId,
    names: listing.mentionNames,
    uploads,
    mayComment: listing.mayComment,
  };
  const orderId = useId();
  const changeOrder = async (order: CommentOrder) => {
    const result = await setCommentOrderAction({ order });
    if (result.ok) router.refresh();
  };
  return (
    <div>
      {listing.mayComment ? (
        <CommentComposer context={context} replyTo={null} label="New comment" />
      ) : (
        <p className="text-sm text-muted">You can read the comments, but not add one.</p>
      )}
      <div className="mt-4 mb-2 flex items-center gap-2">
        <label htmlFor={orderId} className="text-sm text-muted">
          Show
        </label>
        <select
          id={orderId}
          value={listing.order}
          onChange={(event) => void changeOrder(event.target.value as CommentOrder)}
          className={`py-1 text-sm ${inputClass}`}
        >
          <option value="newest">Newest first</option>
          <option value="oldest">Oldest first</option>
        </select>
      </div>
      {listing.threads.length === 0 ? (
        <Empty>No comments yet.</Empty>
      ) : (
        <ul aria-label="Comments" className="divide-y divide-line rounded-md border border-line">
          {listing.threads.map((thread) => (
            <CommentThread key={thread.id} context={context} thread={thread} />
          ))}
        </ul>
      )}
      {listing.total > listing.threads.length && (
        <p className="mt-2 text-sm">
          Showing {listing.threads.length} of {listing.total}.{" "}
          <Link
            href={showMoreHref.replace("COUNT", String(listing.limit + THREAD_PAGE))}
            className="text-link"
            scroll={false}
          >
            Show more
          </Link>
        </p>
      )}
    </div>
  );
}

export type { Context as CommentContext };
