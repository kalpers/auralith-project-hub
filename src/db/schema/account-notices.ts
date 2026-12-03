import { sql } from "drizzle-orm";
import { check, index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

import { NOTICE_KINDS } from "../../modules/auth/notice-kinds";
import { organizations } from "./organizations";
import { users } from "./users";

const list = (values: readonly string[]) => sql.raw(values.map((value) => `'${value}'`).join(", "));

/** Notices shown to the user until dismissed: security changes, and from Phase 5 item access (C5). */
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
    kind: text("kind", { enum: NOTICE_KINDS }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    dismissedAt: timestamp("dismissed_at", { withTimezone: true }),
  },
  (table) => [
    check("account_notices_kind_check", sql`${table.kind} in (${list(NOTICE_KINDS)})`),
    index("account_notices_user_index").on(table.userId),
  ],
);
