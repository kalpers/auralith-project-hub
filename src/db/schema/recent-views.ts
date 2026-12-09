import { sql } from "drizzle-orm";
import { check, index, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";

import { organizations } from "./organizations";
import { users } from "./users";

/**
 * What a person opened last (15.1, Phase 17 D5): one row per person and target, only IDs and a time.
 * Private to its owner, never audited, never shown to anyone else. At most 50 per person.
 */
export const recentViews = pgTable(
  "recent_views",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    kind: text("kind", { enum: ["item", "project"] }).notNull(),
    // An item or project ID. Not a foreign key: it is a pointer, checked on read.
    targetId: uuid("target_id").notNull(),
    viewedAt: timestamp("viewed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("recent_views_unique").on(table.userId, table.kind, table.targetId),
    check("recent_views_kind_check", sql`${table.kind} in ('item', 'project')`),
    index("recent_views_user_index").on(table.userId, table.viewedAt),
  ],
);
