import { sql } from "drizzle-orm";
import { check, pgTable, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";

import { organizations } from "./organizations";
import { users } from "./users";

export const accountLinks = pgTable(
  "account_links",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    purpose: text("purpose", { enum: ["invitation", "reset"] }).notNull(),
    tokenHash: text("token_hash").notNull(),
    // Null when the system made it.
    createdByUserId: uuid("created_by_user_id").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
  },
  (table) => [
    unique("account_links_token_unique").on(table.tokenHash),
    uniqueIndex("account_links_open_unique")
      .on(table.userId, table.purpose)
      .where(sql`${table.usedAt} is null and ${table.cancelledAt} is null`),
    check("account_links_purpose_check", sql`${table.purpose} in ('invitation', 'reset')`),
    check(
      "account_links_end_check",
      sql`${table.usedAt} is null or ${table.cancelledAt} is null`,
    ),
  ],
);
