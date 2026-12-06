import { sql } from "drizzle-orm";
import {
  check,
  date,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";

import { MAX_MINUTES, MAX_WORK_NOTE, WORK_LOG_KINDS, type WorkLogKind } from "../../modules/time-tracking/time-rules";
import { organizations } from "./organizations";
import { projects } from "./projects";
import { users } from "./users";
import { workItems } from "./work-items";

const list = (values: readonly string[]) => sql.raw(values.map((value) => `'${value}'`).join(", "));

/**
 * Time logged on an item (9.5, Phase 12 D14), append-only (`README.md` 7.2). A log is never changed:
 * a correction replaces it with new values, a removal with none (C4, D15). The current logs are
 * those no other row replaces, removals left out.
 */
export const itemWorkLogs = pgTable(
  "item_work_logs",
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
    kind: text("kind").$type<WorkLogKind>().notNull(),
    /** The log a correction or removal replaces. Each log is replaced at most once (D15). */
    replacesLogId: uuid("replaces_log_id").references((): AnyPgColumn => itemWorkLogs.id),
    /** Whose work it is; a correction keeps the original's person. */
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    /** Who wrote this row: the person, or a project admin correcting their log. */
    createdByUserId: uuid("created_by_user_id")
      .notNull()
      .references(() => users.id),
    workDate: date("work_date", { mode: "string" }),
    minutes: integer("minutes"),
    note: text("note").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("item_work_logs_item_index").on(table.itemId, table.createdAt),
    index("item_work_logs_user_index").on(table.userId),
    uniqueIndex("item_work_logs_replaces_unique").on(table.replacesLogId),
    check("item_work_logs_kind_check", sql`${table.kind} in (${list(WORK_LOG_KINDS)})`),
    check(
      "item_work_logs_shape_check",
      sql`(${table.kind} = 'log') = (${table.replacesLogId} is null)
        and (${table.kind} = 'removal') = (${table.minutes} is null)
        and (${table.minutes} is null) = (${table.workDate} is null)
        and (${table.kind} <> 'removal' or ${table.note} = '')`,
    ),
    check(
      "item_work_logs_minutes_check",
      sql`${table.minutes} is null or ${table.minutes} between 1 and ${sql.raw(String(MAX_MINUTES))}`,
    ),
    check("item_work_logs_note_check", sql`length(${table.note}) <= ${sql.raw(String(MAX_WORK_NOTE))}`),
  ],
);
