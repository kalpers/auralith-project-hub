import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

import {
  BOARD_KINDS,
  MAX_CARD_LIMIT,
  MAX_COLUMN_NAME,
  MAX_HIDE_DONE_DAYS,
  type BoardKind,
} from "../../modules/boards/board-rules";
import { organizations } from "./organizations";
import { projects } from "./projects";
import { workflowStatuses } from "./workflows";

const list = (values: readonly string[]) => sql.raw(values.map((value) => `'${value}'`).join(", "));

/** One board per Scrum or Kanban project (4.1, Phase 7 D1). `version` guards its settings (D6). */
export const boards = pgTable(
  "boards",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id),
    kind: text("kind").$type<BoardKind>().notNull(),
    /** Kanban only (4.7, D17). Null shows every Done item. */
    hideDoneAfterDays: integer("hide_done_after_days"),
    /** Kanban only (5.6, Phase 8 D17): the first column moves off the board onto a backlog. */
    backlogEnabled: boolean("backlog_enabled").notNull().default(false),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("boards_project_unique").on(table.projectId),
    check("boards_kind_check", sql`${table.kind} in (${list(BOARD_KINDS)})`),
    check(
      "boards_hide_done_check",
      sql`${table.hideDoneAfterDays} is null or (${table.kind} = 'kanban' and ${table.hideDoneAfterDays} between 1 and ${sql.raw(String(MAX_HIDE_DONE_DAYS))})`,
    ),
    check("boards_backlog_check", sql`not ${table.backlogEnabled} or ${table.kind} = 'kanban'`),
  ],
);

/** A board's columns, left to right (4.2, D1, D7). */
export const boardColumns = pgTable(
  "board_columns",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    boardId: uuid("board_id")
      .notNull()
      .references(() => boards.id),
    name: text("name").notNull(),
    position: integer("position").notNull(),
    /** Kanban only (4.3). */
    cardLimit: integer("card_limit"),
  },
  (table) => [
    uniqueIndex("board_columns_name_unique").on(table.boardId, sql`lower(${table.name})`),
    index("board_columns_board_index").on(table.boardId, table.position),
    check(
      "board_columns_name_check",
      sql`length(trim(${table.name})) > 0 and length(${table.name}) <= ${sql.raw(String(MAX_COLUMN_NAME))}`,
    ),
    check("board_columns_position_check", sql`${table.position} >= 0`),
    check(
      "board_columns_limit_check",
      sql`${table.cardLimit} is null or ${table.cardLimit} between 1 and ${sql.raw(String(MAX_CARD_LIMIT))}`,
    ),
  ],
);

/** Which statuses each column holds. A status is in at most one column of a board (D1, D5). */
export const boardColumnStatuses = pgTable(
  "board_column_statuses",
  {
    boardId: uuid("board_id")
      .notNull()
      .references(() => boards.id),
    columnId: uuid("column_id")
      .notNull()
      .references(() => boardColumns.id, { onDelete: "cascade" }),
    statusId: uuid("status_id")
      .notNull()
      .references(() => workflowStatuses.id),
  },
  (table) => [
    primaryKey({ columns: [table.boardId, table.statusId] }),
    index("board_column_statuses_column_index").on(table.columnId),
    index("board_column_statuses_status_index").on(table.statusId),
  ],
);
