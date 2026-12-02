import { sql } from "drizzle-orm";
import { check, index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

import { organizations } from "./organizations";
import { users } from "./users";

/** Security notices shown to the user until dismissed. */
export const accountNotices = pgTable(
  "account_notices",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    kind: text("kind", {
      enum: [
        "reset_link_created",
        "two_step_removed",
        "email_changed",
        "password_reset",
        "admin_self_granted",
      ],
    }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    dismissedAt: timestamp("dismissed_at", { withTimezone: true }),
  },
  (table) => [
    check(
      "account_notices_kind_check",
      sql`${table.kind} in ('reset_link_created', 'two_step_removed', 'email_changed', 'password_reset', 'admin_self_granted')`,
    ),
    index("account_notices_user_index").on(table.userId),
  ],
);
