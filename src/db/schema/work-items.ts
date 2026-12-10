import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";

import {
  ACCESS_REQUEST_STATES,
  BUILT_IN_KEYS,
  BUILT_IN_LINK_KEYS,
  MAX_LINK_PHRASE,
  type BuiltInLinkType,
  HISTORY_FIELDS,
  ITEM_ICONS,
  ITEM_LEVELS,
  MAX_ESTIMATE,
  MAX_NOTE,
  MAX_SUMMARY,
  MAX_TYPE_NAME,
  type AccessRequestState,
  type BuiltInType,
  type HistoryField,
  type ItemIcon,
  type ItemLevel,
} from "../../modules/work-items/item-rules";
import { MAX_MINUTES } from "../../modules/time-tracking/time-rules";
import { groups } from "./groups";
import { organizations } from "./organizations";
import { projects } from "./projects";
import { sprints } from "./sprints";
import { users } from "./users";
import { resolutions, workflowStatuses } from "./workflows";

const list = (values: readonly string[]) => sql.raw(values.map((value) => `'${value}'`).join(", "));

/** Item types, per organization (2.1, D1). Never deleted in v1. */
export const itemTypes = pgTable(
  "item_types",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    name: text("name").notNull(),
    icon: text("icon").$type<ItemIcon>().notNull(),
    level: text("level").$type<ItemLevel>().notNull(),
    builtIn: text("built_in").$type<BuiltInType>(),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("item_types_name_unique").on(table.organizationId, sql`lower(${table.name})`),
    uniqueIndex("item_types_built_in_unique").on(table.organizationId, table.builtIn),
    check(
      "item_types_name_check",
      sql`length(trim(${table.name})) > 0 and length(${table.name}) <= ${sql.raw(String(MAX_TYPE_NAME))}`,
    ),
    check("item_types_icon_check", sql`${table.icon} in (${list(ITEM_ICONS)})`),
    check("item_types_level_check", sql`${table.level} in (${list(ITEM_LEVELS)})`),
    check("item_types_built_in_check", sql`${table.builtIn} in (${list(BUILT_IN_KEYS)})`),
  ],
);

/** The types a project uses (2.1, D2). */
export const projectItemTypes = pgTable(
  "project_item_types",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id),
    itemTypeId: uuid("item_type_id")
      .notNull()
      .references(() => itemTypes.id),
  },
  (table) => [
    primaryKey({ columns: [table.projectId, table.itemTypeId] }),
    index("project_item_types_type_index").on(table.itemTypeId),
  ],
);

/** Priorities, highest rank first (C4). Seeded; edited by organization admins (Phase 20). */
export const priorities = pgTable(
  "priorities",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    name: text("name").notNull(),
    rank: integer("rank").notNull(),
    /** The priority a new item gets (Phase 20 D3). Exactly one per organization. */
    isDefault: boolean("is_default").notNull().default(false),
    /** Archived priorities stay on their items but are not offered (Phase 20 D3). */
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    version: integer("version").notNull().default(1),
  },
  (table) => [
    uniqueIndex("priorities_default_unique").on(table.organizationId).where(sql`${table.isDefault}`),
    uniqueIndex("priorities_rank_unique").on(table.organizationId, table.rank),
    uniqueIndex("priorities_name_unique").on(table.organizationId, sql`lower(${table.name})`),
  ],
);

/** A work item (2.1 to 2.5, `README.md` 4), in one status of its project's workflow (Phase 6). */
export const workItems = pgTable(
  "work_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id),
    number: integer("number").notNull(),
    itemTypeId: uuid("item_type_id")
      .notNull()
      .references(() => itemTypes.id),
    summary: text("summary").notNull(),
    description: jsonb("description"),
    descriptionSchema: integer("description_schema"),
    priorityId: uuid("priority_id")
      .notNull()
      .references(() => priorities.id),
    assigneeUserId: uuid("assignee_user_id").references(() => users.id),
    reporterUserId: uuid("reporter_user_id")
      .notNull()
      .references(() => users.id),
    /** A subtask's standard item, or a standard item's epic (6.1, Phase 9 D1). Same project. */
    parentId: uuid("parent_id").references((): AnyPgColumn => workItems.id),
    /** Where the item's timeline bar starts (6.3, Phase 9 C1). On or before the due date. */
    startDate: date("start_date", { mode: "string" }),
    dueDate: date("due_date", { mode: "string" }),
    /** Written only by the transition command and the status move job (Phase 6 C1). */
    statusId: uuid("status_id")
      .notNull()
      .references(() => workflowStatuses.id),
    /** Set exactly while the status is in the Done category (3.6, Phase 6 D10). */
    resolutionId: uuid("resolution_id").references(() => resolutions.id),
    /** When the status last changed, for hiding old Done items on Kanban boards (4.7, Phase 7 D17). */
    statusChangedAt: timestamp("status_changed_at", { withTimezone: true }).notNull().defaultNow(),
    /**
     * Board and backlog order: a fractional key compared byte by byte (`README.md` 4, Phase 7 D15).
     * Always read and compared with `collate "C"`.
     */
    rank: text("rank").notNull(),
    /**
     * The planned or active sprint a standard item other than an epic is in, or the completed one a
     * Done item finished in (Phase 8 D2). Subtasks have none: they follow their parent (5.1).
     */
    sprintId: uuid("sprint_id").references(() => sprints.id),
    /** In the project's unit, points or hours (5.5, Phase 8 D14). */
    estimate: numeric("estimate", { precision: 6, scale: 2, mode: "number" }),
    /**
     * Time remaining in minutes, set by people (9.5, Phase 12 D17). While empty it reads as the
     * original estimate less the time spent.
     */
    remainingMinutes: integer("remaining_minutes"),
    /**
     * A points project's original estimate in minutes (Phase 12 C2). An hours project uses
     * `estimate` instead; this one is kept but not shown there.
     */
    originalEstimateMinutes: integer("original_estimate_minutes"),
    version: integer("version").notNull().default(1),
    /** Set while in the project's trash for 30 days (2.10, Phase 18 D18, D23). */
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    deletedByUserId: uuid("deleted_by_user_id").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      "work_items_deleted_check",
      sql`(${table.deletedAt} is null) = (${table.deletedByUserId} is null)`,
    ),
    index("work_items_trash_index")
      .on(table.projectId, table.deletedAt)
      .where(sql`${table.deletedAt} is not null`),
    uniqueIndex("work_items_number_unique").on(table.projectId, table.number),
    index("work_items_project_updated_index").on(table.projectId, table.updatedAt),
    index("work_items_parent_index").on(table.parentId),
    index("work_items_assignee_index").on(table.assigneeUserId),
    index("work_items_reporter_index").on(table.reporterUserId),
    index("work_items_project_status_index").on(table.projectId, table.statusId),
    uniqueIndex("work_items_rank_unique").on(table.projectId, sql`(${table.rank} collate "C")`),
    index("work_items_sprint_index").on(table.sprintId),
    check(
      "work_items_estimate_check",
      sql`${table.estimate} is null or ${table.estimate} between 0 and ${sql.raw(String(MAX_ESTIMATE))}`,
    ),
    check(
      "work_items_time_check",
      sql`(${table.remainingMinutes} is null or ${table.remainingMinutes} between 0 and ${sql.raw(String(MAX_MINUTES))})
        and (${table.originalEstimateMinutes} is null or ${table.originalEstimateMinutes} between 0 and ${sql.raw(String(MAX_MINUTES))})`,
    ),
    check("work_items_number_check", sql`${table.number} > 0`),
    check(
      "work_items_summary_check",
      sql`length(trim(${table.summary})) > 0 and length(${table.summary}) <= ${sql.raw(String(MAX_SUMMARY))}`,
    ),
    check(
      "work_items_description_check",
      sql`(${table.description} is null) = (${table.descriptionSchema} is null)`,
    ),
    check("work_items_parent_check", sql`${table.parentId} <> ${table.id}`),
    check(
      "work_items_dates_check",
      sql`${table.startDate} is null or ${table.dueDate} is null or ${table.startDate} <= ${table.dueDate}`,
    ),
  ],
);

/**
 * The keys an item had in projects it was moved out of (2.8, Phase 18 D13). Numbers are never
 * reused, so the old key always means this item.
 */
export const itemKeyHistory = pgTable(
  "item_key_history",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    itemId: uuid("item_id")
      .notNull()
      .references(() => workItems.id),
    oldProjectKey: text("old_project_key").notNull(),
    oldNumber: integer("old_number").notNull(),
    movedAt: timestamp("moved_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("item_key_history_key_unique").on(table.organizationId, table.oldProjectKey, table.oldNumber),
    index("item_key_history_item_index").on(table.itemId),
  ],
);

/** Kinds of link between items, per organization (2.6, Phase 9 D7). Edited from Phase 20 (16.2). */
export const linkTypes = pgTable(
  "link_types",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    builtIn: text("built_in").$type<BuiltInLinkType>(),
    name: text("name").notNull(),
    /** How the source reads it ("blocks"), and the target ("is blocked by"). */
    outward: text("outward").notNull(),
    inward: text("inward").notNull(),
    /** The same both ways, such as "relates to": stored with the smaller item ID first (D8). */
    symmetric: boolean("symmetric").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    /** Archived types stay on their links but can't be used for new ones (Phase 20 D5). */
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    version: integer("version").notNull().default(1),
  },
  (table) => [
    uniqueIndex("link_types_name_unique").on(table.organizationId, sql`lower(${table.name})`),
    uniqueIndex("link_types_built_in_unique").on(table.organizationId, table.builtIn),
    check("link_types_built_in_check", sql`${table.builtIn} in (${list(BUILT_IN_LINK_KEYS)})`),
    check(
      "link_types_text_check",
      sql`length(trim(${table.name})) > 0 and length(${table.name}) <= ${sql.raw(String(MAX_LINK_PHRASE))}
        and length(trim(${table.outward})) > 0 and length(${table.outward}) <= ${sql.raw(String(MAX_LINK_PHRASE))}
        and length(trim(${table.inward})) > 0 and length(${table.inward}) <= ${sql.raw(String(MAX_LINK_PHRASE))}`,
    ),
  ],
);

/** A link between two items, read from both ends (2.6, Phase 9 D8). May cross projects. */
export const workItemLinks = pgTable(
  "work_item_links",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    linkTypeId: uuid("link_type_id")
      .notNull()
      .references(() => linkTypes.id),
    sourceItemId: uuid("source_item_id")
      .notNull()
      .references(() => workItems.id),
    targetItemId: uuid("target_item_id")
      .notNull()
      .references(() => workItems.id),
    createdByUserId: uuid("created_by_user_id")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("work_item_links_unique").on(table.linkTypeId, table.sourceItemId, table.targetItemId),
    index("work_item_links_source_index").on(table.sourceItemId),
    index("work_item_links_target_index").on(table.targetItemId),
    check("work_item_links_self_check", sql`${table.sourceItemId} <> ${table.targetItemId}`),
  ],
);

/** Labels on an item, kept as first typed and matched without regard to case (D5). */
export const workItemLabels = pgTable(
  "work_item_labels",
  {
    itemId: uuid("item_id")
      .notNull()
      .references(() => workItems.id),
    label: text("label").notNull(),
  },
  (table) => [
    uniqueIndex("work_item_labels_unique").on(table.itemId, sql`lower(${table.label})`),
    index("work_item_labels_label_index").on(sql`lower(${table.label})`),
    check("work_item_labels_label_check", sql`length(${table.label}) between 1 and 50 and ${table.label} !~ '[[:space:],]'`),
  ],
);

/** An item's restriction: only its members may see it (12.5, D21). Subtasks follow their parent. */
export const workItemRestrictions = pgTable("work_item_restrictions", {
  itemId: uuid("item_id")
    .primaryKey()
    .references(() => workItems.id),
  organizationId: uuid("organization_id")
    .notNull()
    .references(() => organizations.id),
  setByUserId: uuid("set_by_user_id")
    .notNull()
    .references(() => users.id),
  setAt: timestamp("set_at", { withTimezone: true }).notNull().defaultNow(),
});

export const workItemRestrictionMembers = pgTable(
  "work_item_restriction_members",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    itemId: uuid("item_id")
      .notNull()
      .references(() => workItemRestrictions.itemId),
    userId: uuid("user_id").references(() => users.id),
    groupId: uuid("group_id").references(() => groups.id),
  },
  (table) => [
    check(
      "work_item_restriction_members_check",
      sql`num_nonnulls(${table.userId}, ${table.groupId}) = 1`,
    ),
    uniqueIndex("work_item_restriction_members_user_unique").on(table.itemId, table.userId),
    uniqueIndex("work_item_restriction_members_group_unique").on(table.itemId, table.groupId),
    index("work_item_restriction_members_user_index").on(table.userId),
    index("work_item_restriction_members_group_index").on(table.groupId),
  ],
);

/** Every change to an item, append-only (9.3, D20). */
export const workItemHistory = pgTable(
  "work_item_history",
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
    changeId: uuid("change_id").notNull(),
    actorUserId: uuid("actor_user_id")
      .notNull()
      .references(() => users.id),
    field: text("field").$type<HistoryField>().notNull(),
    fromValue: jsonb("from_value"),
    toValue: jsonb("to_value"),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("work_item_history_item_index").on(table.itemId, table.occurredAt),
    // Reports and the activity gadget read a project's changes over a range (Phase 16 D28).
    index("work_item_history_project_index").on(table.projectId, table.field, table.occurredAt),
    check("work_item_history_field_check", sql`${table.field} in (${list(HISTORY_FIELDS)})`),
  ],
);

/** Asking for access to an item from its "Not found or no access" page (12.7, D25). */
export const itemAccessRequests = pgTable(
  "item_access_requests",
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
    requesterUserId: uuid("requester_user_id")
      .notNull()
      .references(() => users.id),
    note: text("note").notNull().default(""),
    state: text("state").$type<AccessRequestState>().notNull().default("open"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    resolvedByUserId: uuid("resolved_by_user_id").references(() => users.id),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("item_access_requests_open_unique")
      .on(table.itemId, table.requesterUserId)
      .where(sql`${table.state} = 'open'`),
    index("item_access_requests_project_index").on(table.projectId, table.state),
    index("item_access_requests_requester_index").on(table.requesterUserId, table.state),
    check("item_access_requests_state_check", sql`${table.state} in (${list(ACCESS_REQUEST_STATES)})`),
    check(
      "item_access_requests_note_check",
      sql`length(${table.note}) <= ${sql.raw(String(MAX_NOTE))}`,
    ),
  ],
);
