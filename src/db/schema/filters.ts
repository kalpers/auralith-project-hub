import { sql } from "drizzle-orm";
import { check, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

import { MAX_FILTER_TEXT } from "../../modules/filters/filter-language";
import { BULK_OUTCOMES, BULK_SKIP_REASONS, MAX_FILTER_NAME, MAX_QUICK_FILTERS } from "../../modules/filters/saved-filter-rules";
import { backgroundJobs } from "./background-jobs";
import { groups } from "./groups";
import { organizations } from "./organizations";
import { projects } from "./projects";
import { sbus } from "./sbus";
import { users } from "./users";
import { workItems } from "./work-items";

const list = (values: readonly string[]) => sql.raw(values.map((value) => `'${value}'`).join(", "));

/**
 * A person's saved filter (8.4, Phase 14 D20): its text, which holds its sort, and its list columns.
 * Private to its owner unless shared. Runs for each person under their own access.
 */
export const savedFilters = pgTable(
  "saved_filters",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id),
    name: text("name").notNull(),
    query: text("query").notNull(),
    columns: jsonb("columns").$type<string[]>().notNull().default([]),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("saved_filters_name_unique").on(table.ownerUserId, sql`lower(${table.name})`),
    check(
      "saved_filters_name_check",
      sql`length(trim(${table.name})) > 0 and length(${table.name}) <= ${sql.raw(String(MAX_FILTER_NAME))}`,
    ),
    check("saved_filters_query_check", sql`length(${table.query}) <= ${sql.raw(String(MAX_FILTER_TEXT))}`),
    check("saved_filters_columns_check", sql`jsonb_typeof(${table.columns}) = 'array' and jsonb_array_length(${table.columns}) <= 20`),
  ],
);

/** Who a filter is shared with: a group, an SBU or a project's people (8.4, D21). */
export const savedFilterShares = pgTable(
  "saved_filter_shares",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    filterId: uuid("filter_id")
      .notNull()
      .references(() => savedFilters.id, { onDelete: "cascade" }),
    groupId: uuid("group_id").references(() => groups.id),
    sbuId: uuid("sbu_id").references(() => sbus.id),
    projectId: uuid("project_id").references(() => projects.id),
  },
  (table) => [
    check("saved_filter_shares_target_check", sql`num_nonnulls(${table.groupId}, ${table.sbuId}, ${table.projectId}) = 1`),
    uniqueIndex("saved_filter_shares_group_unique").on(table.filterId, table.groupId).where(sql`${table.groupId} is not null`),
    uniqueIndex("saved_filter_shares_sbu_unique").on(table.filterId, table.sbuId).where(sql`${table.sbuId} is not null`),
    uniqueIndex("saved_filter_shares_project_unique").on(table.filterId, table.projectId).where(sql`${table.projectId} is not null`),
    index("saved_filter_shares_filter_index").on(table.filterId),
    index("saved_filter_shares_group_index").on(table.groupId),
    index("saved_filter_shares_sbu_index").on(table.sbuId),
    index("saved_filter_shares_project_index").on(table.projectId),
  ],
);

/** Saved filters a project's admins put on its board and backlog, in order (4.5, D22). */
export const projectQuickFilters = pgTable(
  "project_quick_filters",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id),
    filterId: uuid("filter_id")
      .notNull()
      .references(() => savedFilters.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.projectId, table.filterId] }),
    index("project_quick_filters_filter_index").on(table.filterId),
    check(
      "project_quick_filters_position_check",
      sql`${table.position} between 0 and ${sql.raw(String(MAX_QUICK_FILTERS - 1))}`,
    ),
  ],
);

/**
 * The items of a bulk edit and what happened to each (8.6, D25, D28). The selection is fixed when
 * the job starts. Removed with its job after 30 days.
 */
export const bulkEditItems = pgTable(
  "bulk_edit_items",
  {
    jobId: uuid("job_id")
      .notNull()
      .references(() => backgroundJobs.id, { onDelete: "cascade" }),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    itemId: uuid("item_id")
      .notNull()
      .references(() => workItems.id),
    position: integer("position").notNull(),
    outcome: text("outcome").$type<(typeof BULK_OUTCOMES)[number]>().notNull().default("pending"),
    reason: text("reason").$type<(typeof BULK_SKIP_REASONS)[number]>(),
  },
  (table) => [
    primaryKey({ columns: [table.jobId, table.itemId] }),
    index("bulk_edit_items_item_index").on(table.itemId),
    index("bulk_edit_items_pending_index").on(table.jobId, table.position).where(sql`${table.outcome} = 'pending'`),
    check("bulk_edit_items_outcome_check", sql`${table.outcome} in (${list(BULK_OUTCOMES)})`),
    check(
      "bulk_edit_items_reason_check",
      sql`(${table.outcome} = 'skipped') = (${table.reason} is not null) and (${table.reason} is null or ${table.reason} in (${list(BULK_SKIP_REASONS)}))`,
    ),
  ],
);
