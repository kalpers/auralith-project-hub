import { sql } from "drizzle-orm";
import { check, index, integer, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

import { organizations } from "./organizations";
import { users } from "./users";

export const JOB_STATUSES = ["queued", "running", "succeeded", "failed", "cancelled"] as const;

/**
 * Batched, resumable work (README 7.7, Phase 1 D14, D15). Each batch commits its work together
 * with the new cursor and counts, so a crash repeats nothing and skips nothing.
 */
export const backgroundJobs = pgTable(
  "background_jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    kind: text("kind").notNull(),
    status: text("status", { enum: JOB_STATUSES }).notNull().default("queued"),
    // Null for system jobs.
    requestedByUserId: uuid("requested_by_user_id").references(() => users.id),
    // IDs and small values only, validated per kind.
    input: jsonb("input").$type<Record<string, unknown>>().notNull(),
    // Where the next batch starts. Null before the first batch.
    cursor: jsonb("cursor").$type<Record<string, unknown>>(),
    result: jsonb("result").$type<Record<string, unknown>>(),
    processedCount: integer("processed_count").notNull().default(0),
    skippedCount: integer("skipped_count").notNull().default(0),
    totalCount: integer("total_count"),
    // Failed attempts at the current batch. Reset when a batch commits.
    attempts: integer("attempts").notNull().default(0),
    availableAt: timestamp("available_at", { withTimezone: true }).notNull().defaultNow(),
    leaseToken: uuid("lease_token"),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    cancelRequestedAt: timestamp("cancel_requested_at", { withTimezone: true }),
    lastErrorCode: text("last_error_code"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (table) => [
    check(
      "background_jobs_status_check",
      sql`${table.status} in ('queued', 'running', 'succeeded', 'failed', 'cancelled')`,
    ),
    check(
      "background_jobs_counts_check",
      sql`${table.processedCount} >= 0 and ${table.skippedCount} >= 0 and ${table.attempts} >= 0 and coalesce(${table.totalCount}, 0) >= 0`,
    ),
    check(
      "background_jobs_lease_check",
      sql`(${table.status} = 'running') = (${table.leaseToken} is not null) and (${table.status} = 'running') = (${table.leaseExpiresAt} is not null)`,
    ),
    check(
      "background_jobs_finished_check",
      sql`(${table.status} in ('succeeded', 'failed', 'cancelled')) = (${table.finishedAt} is not null)`,
    ),
    index("background_jobs_status_due_index").on(table.status, table.availableAt),
  ],
);
