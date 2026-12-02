import { sql } from "drizzle-orm";
import { check, index, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

import { organizations } from "./organizations";

/** Append-only: triggers refuse UPDATE, DELETE and TRUNCATE, and the runtime role may only add. */
export const auditEvents = pgTable(
  "audit_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    event: text("event").notNull(),
    actorType: text("actor_type", { enum: ["system", "user"] }).notNull(),
    // The users table comes in Phase 2, which adds the foreign key (D8).
    actorUserId: uuid("actor_user_id"),
    targetType: text("target_type").notNull(),
    targetId: uuid("target_id").notNull(),
    details: jsonb("details").$type<Record<string, unknown>>().notNull(),
    requestId: uuid("request_id"),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("audit_events_actor_type_check", sql`${table.actorType} in ('system', 'user')`),
    check(
      "audit_events_actor_user_check",
      sql`(${table.actorType} = 'user') = (${table.actorUserId} is not null)`,
    ),
    index("audit_events_organization_time_index").on(table.organizationId, table.occurredAt),
    index("audit_events_target_index").on(table.targetType, table.targetId),
  ],
);
