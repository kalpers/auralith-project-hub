import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";

import { organizations } from "./organizations";
import { projects } from "./projects";
import { users } from "./users";
import { workItems } from "./work-items";

/**
 * A comment on an item, or a reply in a comment's thread (9.1, Phase 12 D1, D2). Who may read it is
 * decided by its item, through the permissions module. Deleting one clears its body and keeps the
 * row, so replies stay in place (D5).
 */
export const itemComments = pgTable(
  "item_comments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id),
    itemId: uuid("item_id")
      .notNull()
      .references(() => workItems.id),
    /** The top-level comment a reply belongs to; null for a top-level comment (D2). */
    threadId: uuid("thread_id").references((): AnyPgColumn => itemComments.id),
    authorUserId: uuid("author_user_id")
      .notNull()
      .references(() => users.id),
    body: jsonb("body"),
    bodySchema: integer("body_schema"),
    editedAt: timestamp("edited_at", { withTimezone: true }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    deletedByUserId: uuid("deleted_by_user_id").references(() => users.id),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("item_comments_item_index").on(table.itemId, table.createdAt),
    index("item_comments_thread_index").on(table.threadId, table.createdAt),
    // The activity gadget reads a project's recent comments (Phase 16 D28).
    index("item_comments_project_index").on(table.projectId, table.createdAt),
    index("item_comments_author_index").on(table.authorUserId),
    check("item_comments_thread_check", sql`${table.threadId} <> ${table.id}`),
    check(
      "item_comments_deleted_check",
      sql`(${table.deletedAt} is null) = (${table.deletedByUserId} is null)
        and (${table.deletedAt} is null) = (${table.body} is not null)
        and (${table.body} is null) = (${table.bodySchema} is null)`,
    ),
  ],
);

/** A person's emoji on a comment (9.1, D7), each emoji once per person. */
export const commentReactions = pgTable(
  "comment_reactions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    commentId: uuid("comment_id")
      .notNull()
      .references(() => itemComments.id),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    emoji: text("emoji").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("comment_reactions_unique").on(table.commentId, table.userId, table.emoji),
    index("comment_reactions_user_index").on(table.userId),
    check("comment_reactions_emoji_check", sql`length(${table.emoji}) between 1 and 32`),
  ],
);
