import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

import { backgroundJobs } from "./background-jobs";
import { DEFAULT_EMAIL, NOTIFICATION_KINDS, type NotificationKind } from "../../modules/notifications/notification-kinds";
import { itemComments } from "./comments";
import { organizations } from "./organizations";
import { projects } from "./projects";
import { sprints } from "./sprints";
import { users } from "./users";
import { itemAccessRequests, workItems } from "./work-items";

const list = (values: readonly string[]) => sql.raw(values.map((value) => `'${value}'`).join(", "));

const id = () => uuid("id").primaryKey().defaultRandom();
const organizationId = () =>
  uuid("organization_id")
    .notNull()
    .references(() => organizations.id);
const userId = () =>
  uuid("user_id")
    .notNull()
    .references(() => users.id);
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

/**
 * A person's notices (area 11, Phase 13). Shown, counted, opened and emailed only while the person
 * may see what they are about (D15). Hold IDs and field names only, never text. Kept 90 days.
 */
export const notifications = pgTable(
  "notifications",
  {
    id: id(),
    organizationId: organizationId(),
    userId: userId(),
    kind: text("kind").$type<NotificationKind>().notNull(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id),
    // Every kind but the sprint ones is about one item.
    itemId: uuid("item_id").references(() => workItems.id),
    sprintId: uuid("sprint_id").references(() => sprints.id),
    // Who caused it. None for due date reminders.
    actorUserId: uuid("actor_user_id").references(() => users.id),
    // The comment it is about: the latest of a group of comments, or the one a mention is in.
    commentId: uuid("comment_id").references(() => itemComments.id),
    accessRequestId: uuid("access_request_id").references(() => itemAccessRequests.id),
    // The bulk edit a `bulk_changed` notice is about (Phase 14 C5). Goes with the job after 30 days.
    bulkJobId: uuid("bulk_job_id").references(() => backgroundJobs.id, { onDelete: "cascade" }),
    // The fields a change notice covers: history field names, or `custom-field:<id>` (D10).
    fields: jsonb("fields").$type<string[]>().notNull().default([]),
    // The due date a reminder is for (D12).
    dueDate: date("due_date", { mode: "string" }),
    // The outbox event it came from, so a repeat makes no second one (D24).
    sourceEventId: uuid("source_event_id"),
    readAt: timestamp("read_at", { withTimezone: true }),
    // Set while an email waits to be sent (D11, D22).
    emailDueAt: timestamp("email_due_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("notifications_kind_check", sql`${table.kind} in (${list(NOTIFICATION_KINDS)})`),
    check(
      "notifications_target_check",
      sql`case when ${table.kind} in ('sprint_started', 'sprint_completed')
        then ${table.sprintId} is not null and ${table.itemId} is null and ${table.bulkJobId} is null
        when ${table.kind} = 'bulk_changed'
        then ${table.bulkJobId} is not null and ${table.itemId} is null and ${table.sprintId} is null
        else ${table.itemId} is not null and ${table.sprintId} is null and ${table.bulkJobId} is null end`,
    ),
    check(
      "notifications_actor_check",
      sql`(${table.kind} = 'due_soon') = (${table.actorUserId} is null)`,
    ),
    check(
      "notifications_comment_check",
      sql`case when ${table.kind} = 'commented' then ${table.commentId} is not null
        when ${table.kind} = 'mentioned' then true else ${table.commentId} is null end`,
    ),
    check(
      "notifications_request_check",
      sql`(${table.kind} = 'access_requested') = (${table.accessRequestId} is not null)`,
    ),
    check("notifications_due_check", sql`(${table.kind} = 'due_soon') = (${table.dueDate} is not null)`),
    check(
      "notifications_fields_check",
      sql`jsonb_typeof(${table.fields}) = 'array' and (${table.kind} in ('changed', 'bulk_changed') or ${table.fields} = '[]'::jsonb)`,
    ),
    unique("notifications_source_unique").on(table.userId, table.sourceEventId),
    uniqueIndex("notifications_due_unique")
      .on(table.userId, table.itemId, table.dueDate)
      .where(sql`${table.kind} = 'due_soon'`),
    index("notifications_user_index").on(table.userId, table.updatedAt),
    index("notifications_unread_index").on(table.userId).where(sql`${table.readAt} is null`),
    index("notifications_item_index").on(table.itemId),
    index("notifications_comment_index").on(table.commentId),
    index("notifications_request_index").on(table.accessRequestId),
    index("notifications_sprint_index").on(table.sprintId),
    index("notifications_bulk_index").on(table.bulkJobId),
    index("notifications_updated_index").on(table.updatedAt),
  ],
);

/** Who watches an item (11.1). Private to each person; a muted watch is remembered (D3). */
export const itemWatches = pgTable(
  "item_watches",
  {
    id: id(),
    organizationId: organizationId(),
    userId: userId(),
    itemId: uuid("item_id")
      .notNull()
      .references(() => workItems.id),
    state: text("state", { enum: ["watching", "muted"] }).notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    unique("item_watches_unique").on(table.userId, table.itemId),
    check("item_watches_state_check", sql`${table.state} in ('watching', 'muted')`),
    index("item_watches_item_index").on(table.itemId, table.state),
  ],
);

/** A person's choices (11.1, 11.3, D2, D20). Someone without a row has the defaults. */
export const notificationPreferences = pgTable(
  "notification_preferences",
  {
    id: id(),
    organizationId: organizationId(),
    userId: userId(),
    autoWatch: boolean("auto_watch").notNull().default(true),
    emailAssigned: boolean("email_assigned").notNull().default(DEFAULT_EMAIL.assigned),
    emailMentioned: boolean("email_mentioned").notNull().default(DEFAULT_EMAIL.mentioned),
    emailCommented: boolean("email_commented").notNull().default(DEFAULT_EMAIL.commented),
    emailStatus: boolean("email_status").notNull().default(DEFAULT_EMAIL.status),
    emailFields: boolean("email_fields").notNull().default(DEFAULT_EMAIL.fields),
    emailDue: boolean("email_due").notNull().default(DEFAULT_EMAIL.due),
    emailSprints: boolean("email_sprints").notNull().default(DEFAULT_EMAIL.sprints),
    emailAccessRequests: boolean("email_access_requests").notNull().default(DEFAULT_EMAIL.accessRequests),
    emailRestrictionRemoved: boolean("email_restriction_removed")
      .notNull()
      .default(DEFAULT_EMAIL.restrictionRemoved),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => sql`now()`),
  },
  (table) => [unique("notification_preferences_user_unique").on(table.userId)],
);

/** Due dates already reminded about, one row per item and date (D12). */
export const itemDueReminders = pgTable(
  "item_due_reminders",
  {
    id: id(),
    organizationId: organizationId(),
    itemId: uuid("item_id")
      .notNull()
      .references(() => workItems.id),
    dueDate: date("due_date", { mode: "string" }).notNull(),
    createdAt: createdAt(),
  },
  (table) => [unique("item_due_reminders_unique").on(table.itemId, table.dueDate)],
);
