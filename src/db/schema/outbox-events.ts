import { sql } from "drizzle-orm";
import { check, index, integer, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

import { organizations } from "./organizations";

/** Events delivered after commit, at least once (Phase 1 D9). Payloads hold IDs only. */
export const outboxEvents = pgTable(
  "outbox_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    event: text("event").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    status: text("status", { enum: ["pending", "processing", "delivered", "failed"] })
      .notNull()
      .default("pending"),
    attempts: integer("attempts").notNull().default(0),
    availableAt: timestamp("available_at", { withTimezone: true }).notNull().defaultNow(),
    leaseToken: uuid("lease_token"),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    lastErrorCode: text("last_error_code"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
  },
  (table) => [
    check(
      "outbox_events_status_check",
      sql`${table.status} in ('pending', 'processing', 'delivered', 'failed')`,
    ),
    check("outbox_events_attempts_check", sql`${table.attempts} >= 0`),
    check(
      "outbox_events_lease_check",
      sql`(${table.status} = 'processing') = (${table.leaseToken} is not null) and (${table.status} = 'processing') = (${table.leaseExpiresAt} is not null)`,
    ),
    check(
      "outbox_events_delivered_check",
      sql`(${table.status} = 'delivered') = (${table.deliveredAt} is not null)`,
    ),
    index("outbox_events_status_due_index").on(table.status, table.availableAt),
  ],
);
