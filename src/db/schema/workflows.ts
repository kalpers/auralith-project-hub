import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

import {
  MAX_STATUS_NAME,
  MAX_TRANSITION_NAME,
  REQUIRABLE_FIELDS,
  RULE_PERMISSIONS,
  STATUS_CATEGORIES,
  type RequirableField,
  type RulePermission,
  type StatusCategory,
  type WorkflowDefinition,
} from "../../modules/workflows/workflow-rules";
import { backgroundJobs } from "./background-jobs";
import { organizations } from "./organizations";
import { projects } from "./projects";
import { users } from "./users";

const list = (values: readonly string[]) => sql.raw(values.map((value) => `'${value}'`).join(", "));

/** One workflow per project (3.2, D2). `version` guards drafts and publishing. */
export const workflows = pgTable(
  "workflows",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id),
    publishedVersion: integer("published_version").notNull().default(1),
    /** Unpublished edits (D13). Null when there are none. */
    draft: jsonb("draft").$type<WorkflowDefinition>(),
    draftUpdatedByUserId: uuid("draft_updated_by_user_id").references(() => users.id),
    draftUpdatedAt: timestamp("draft_updated_at", { withTimezone: true }),
    /** The latest status move job (D14). Cleared when old finished jobs are deleted. */
    moveJobId: uuid("move_job_id").references(() => backgroundJobs.id, { onDelete: "set null" }),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("workflows_project_unique").on(table.projectId),
    check("workflows_published_version_check", sql`${table.publishedVersion} > 0`),
  ],
);

/** A workflow's statuses (3.1, D1). Removed ones are kept so history keeps their names (D3). */
export const workflowStatuses = pgTable(
  "workflow_statuses",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    workflowId: uuid("workflow_id")
      .notNull()
      .references(() => workflows.id),
    name: text("name").notNull(),
    category: text("category").$type<StatusCategory>().notNull(),
    position: integer("position").notNull(),
    /** Where new items start (D5). */
    isInitial: boolean("is_initial").notNull().default(false),
    removedAt: timestamp("removed_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("workflow_statuses_name_unique")
      .on(table.workflowId, sql`lower(${table.name})`)
      .where(sql`${table.removedAt} is null`),
    uniqueIndex("workflow_statuses_initial_unique")
      .on(table.workflowId)
      .where(sql`${table.isInitial} and ${table.removedAt} is null`),
    index("workflow_statuses_workflow_index").on(table.workflowId, table.position),
    check(
      "workflow_statuses_name_check",
      sql`length(trim(${table.name})) > 0 and length(${table.name}) <= ${sql.raw(String(MAX_STATUS_NAME))}`,
    ),
    check("workflow_statuses_category_check", sql`${table.category} in (${list(STATUS_CATEGORIES)})`),
    check("workflow_statuses_position_check", sql`${table.position} >= 0`),
    check(
      "workflow_statuses_initial_check",
      sql`not (${table.isInitial} and ${table.removedAt} is not null)`,
    ),
  ],
);

/** Transitions between statuses, or from any status (3.4, D7), with their rules (3.5, D8, D9). */
export const workflowTransitions = pgTable(
  "workflow_transitions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    workflowId: uuid("workflow_id")
      .notNull()
      .references(() => workflows.id),
    /** Null for "from any". */
    fromStatusId: uuid("from_status_id").references(() => workflowStatuses.id),
    toStatusId: uuid("to_status_id")
      .notNull()
      .references(() => workflowStatuses.id),
    name: text("name").notNull().default(""),
    permission: text("permission").$type<RulePermission>(),
    requiredFields: text("required_fields")
      .array()
      .$type<RequirableField[]>()
      .notNull()
      .default(sql`'{}'::text[]`),
  },
  (table) => [
    uniqueIndex("workflow_transitions_pair_unique")
      .on(table.workflowId, table.fromStatusId, table.toStatusId)
      .where(sql`${table.fromStatusId} is not null`),
    uniqueIndex("workflow_transitions_any_unique")
      .on(table.workflowId, table.toStatusId)
      .where(sql`${table.fromStatusId} is null`),
    index("workflow_transitions_workflow_index").on(table.workflowId),
    check(
      "workflow_transitions_name_check",
      sql`length(${table.name}) <= ${sql.raw(String(MAX_TRANSITION_NAME))}`,
    ),
    check("workflow_transitions_self_check", sql`${table.fromStatusId} is distinct from ${table.toStatusId}`),
    check(
      "workflow_transitions_permission_check",
      sql`${table.permission} is null or ${table.permission} in (${list(RULE_PERMISSIONS)})`,
    ),
    check(
      "workflow_transitions_fields_check",
      sql`${table.requiredFields} <@ array[${list(REQUIRABLE_FIELDS)}]::text[]`,
    ),
  ],
);

/** Each published version, as it was (3.7, D2). Append-only. */
export const workflowVersions = pgTable(
  "workflow_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    workflowId: uuid("workflow_id")
      .notNull()
      .references(() => workflows.id),
    version: integer("version").notNull(),
    definition: jsonb("definition").$type<WorkflowDefinition>().notNull(),
    /** Null for the starter a project or the upgrade created. */
    publishedByUserId: uuid("published_by_user_id").references(() => users.id),
    publishedAt: timestamp("published_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("workflow_versions_unique").on(table.workflowId, table.version),
    check("workflow_versions_version_check", sql`${table.version} > 0`),
  ],
);

/** Resolutions, the default at rank 1 (3.6, C5). Seeded; edited from Phase 20. */
export const resolutions = pgTable(
  "resolutions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    name: text("name").notNull(),
    rank: integer("rank").notNull(),
    /** The resolution a move into Done gets when none is chosen. Exactly one per organization. */
    isDefault: boolean("is_default").notNull().default(false),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    version: integer("version").notNull().default(1),
  },
  (table) => [
    uniqueIndex("resolutions_default_unique").on(table.organizationId).where(sql`${table.isDefault}`),
    uniqueIndex("resolutions_rank_unique").on(table.organizationId, table.rank),
    uniqueIndex("resolutions_name_unique").on(table.organizationId, sql`lower(${table.name})`),
  ],
);
