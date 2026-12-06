import { describe, expect, it } from "vitest";

import { ContentError } from "@/modules/work-items/content";

import {
  MAX_COMMENT_BYTES,
  mayDeleteComment,
  mayEditComment,
  parseCommentBody,
  parseCommentOrder,
  QUICK_REACTIONS,
  threadFor,
  threadLimit,
} from "./comment-rules";
import { isKnownEmoji } from "./emoji";

const paragraph = (text: string) => ({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });

describe("comment bodies (D1)", () => {
  it("takes rich text schema version 2, with mentions and images", () => {
    const doc = {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "mention", attrs: { id: "0b0e6c5e-5c43-4c1f-9b39-3c8f3c7a9d10", label: "Ann" } }] },
        { type: "image", attrs: { attachmentId: "1b0e6c5e-5c43-4c1f-9b39-3c8f3c7a9d10", alt: "Chart", width: 50 } },
        { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Steps" }] },
      ],
    };
    const parsed = parseCommentBody(doc);
    expect(parsed.content).toHaveLength(3);
    expect(parsed.content[0]).toEqual({
      type: "paragraph",
      content: [{ type: "mention", attrs: { id: "0b0e6c5e-5c43-4c1f-9b39-3c8f3c7a9d10" } }],
    });
  });

  it("refuses an empty comment, anything outside the schema, and anything over 64 KB", () => {
    expect(() => parseCommentBody({ type: "doc", content: [{ type: "paragraph" }] })).toThrow(ContentError);
    expect(() => parseCommentBody({ type: "doc", content: [] })).toThrow(ContentError);
    expect(() => parseCommentBody({ type: "doc", content: [{ type: "html", text: "<b>" }] })).toThrow(ContentError);
    expect(() => parseCommentBody("<p>hi</p>")).toThrow(ContentError);
    expect(() => parseCommentBody(paragraph("x".repeat(MAX_COMMENT_BYTES)))).toThrow(ContentError);
    expect(parseCommentBody(paragraph("x".repeat(MAX_COMMENT_BYTES - 200))).content).toHaveLength(1);
  });
});

describe("threads, order and paging (D2, D8)", () => {
  it("puts a reply to a reply in the top-level comment's thread", () => {
    expect(threadFor(null)).toBeNull();
    expect(threadFor({ id: "top", threadId: null })).toBe("top");
    expect(threadFor({ id: "reply", threadId: "top" })).toBe("top");
  });

  it("shows 20 threads at first, more when asked, at most 2,000", () => {
    expect(threadLimit(undefined)).toBe(20);
    expect(threadLimit(5)).toBe(20);
    expect(threadLimit(40)).toBe(40);
    expect(threadLimit(9999)).toBe(2000);
    expect(threadLimit(20.5)).toBe(20);
  });

  it("reads the chosen order, newest first otherwise", () => {
    expect(parseCommentOrder("oldest")).toBe("oldest");
    expect(parseCommentOrder("newest")).toBe("newest");
    expect(parseCommentOrder(undefined)).toBe("newest");
    expect(parseCommentOrder("random")).toBe("newest");
  });
});

describe("who may edit and delete (D3 to D5)", () => {
  const commenter = new Set(["project.browse", "items.comment"] as const);
  const reader = new Set(["project.browse"] as const);
  const admin = new Set(["project.browse", "project.administer", "items.comment"] as const);

  it("lets the author edit while they may comment, and nobody else", () => {
    expect(mayEditComment(commenter, "me", "me")).toBe(true);
    expect(mayEditComment(reader, "me", "me")).toBe(false);
    expect(mayEditComment(admin, "me", "them")).toBe(false);
  });

  it("lets the author or a project admin delete", () => {
    expect(mayDeleteComment(commenter, "me", "me")).toBe(true);
    expect(mayDeleteComment(commenter, "me", "them")).toBe(false);
    expect(mayDeleteComment(reader, "me", "me")).toBe(false);
    expect(mayDeleteComment(admin, "me", "them")).toBe(true);
  });
});

describe("reactions (D7)", () => {
  it("knows the quick reactions and other emoji, and refuses anything else", async () => {
    for (const emoji of QUICK_REACTIONS) expect(await isKnownEmoji(emoji)).toBe(true);
    expect(await isKnownEmoji("🚀")).toBe(true);
    for (const value of ["a", ":+1:", "👍👍", "🇦", "<script>", ""]) expect(await isKnownEmoji(value)).toBe(false);
  });
});
