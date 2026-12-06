import { sql } from "drizzle-orm";
import { customType, index, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

import { itemComments } from "./comments";
import { organizations } from "./organizations";
import { projects } from "./projects";
import { workItems } from "./work-items";

const tsvector = customType<{ data: string }>({ dataType: () => "tsvector" });

/**
 * What full-text search finds (8.2, Phase 14 D9, D10): one row per item, with its summary (weight
 * A), key and labels (B) and description (C), and one per comment that isn't deleted (C). Written in
 * the same transaction as the text it holds. Who may see a row is decided by its item when
 * searching, through the permissions module.
 */
export const itemSearchEntries = pgTable(
  "item_search_entries",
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
    // Null for the item's own row.
    commentId: uuid("comment_id").references(() => itemComments.id),
    // The text the vector was built from, kept so a change of language can rebuild it (D12).
    title: text("title").notNull().default(""),
    labels: text("labels").notNull().default(""),
    body: text("body").notNull().default(""),
    vector: tsvector("vector").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("item_search_entries_item_unique").on(table.itemId).where(sql`${table.commentId} is null`),
    uniqueIndex("item_search_entries_comment_unique").on(table.commentId).where(sql`${table.commentId} is not null`),
    index("item_search_entries_item_index").on(table.itemId),
    index("item_search_entries_vector_index").using("gin", table.vector),
  ],
);
