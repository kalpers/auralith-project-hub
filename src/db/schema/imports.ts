import { sql } from "drizzle-orm";
import { check, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

import { IMPORT_STATES, type ImportMapping, type ImportState } from "../../modules/import-export/import-rules";
import { backgroundJobs } from "./background-jobs";
import { organizations } from "./organizations";
import { projects } from "./projects";
import { users } from "./users";
import { workItems } from "./work-items";

/**
 * One CSV import into one project (17.2, Phase 19 D9, D20). The uploaded text is kept only while the
 * import is being prepared and run: it is cleared when the run ends or is cancelled, or after a day.
 * A finished run keeps, for a week, the rows that failed, as CSV for their starter and the project's
 * administrators. No cell value is kept anywhere else.
 */
export const importRuns = pgTable(
  "import_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    startedByUserId: uuid("started_by_user_id")
      .notNull()
      .references(() => users.id),
    state: text("state").$type<ImportState>().notNull().default("uploaded"),
    /** The file's header cells: column names, not values. */
    header: jsonb("header").$type<string[]>().notNull(),
    rowCount: integer("row_count").notNull(),
    mapping: jsonb("mapping").$type<ImportMapping>(),
    fileText: text("file_text"),
    failedCsv: text("failed_csv"),
    jobId: uuid("job_id").references(() => backgroundJobs.id, { onDelete: "set null" }),
    /** From the last check: rows that would be created and rows with a problem. */
    checkedOk: integer("checked_ok"),
    checkedFailed: integer("checked_failed"),
    created: integer("created").notNull().default(0),
    failed: integer("failed").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (table) => [
    index("import_runs_project_index").on(table.projectId, table.createdAt),
    index("import_runs_user_index").on(table.startedByUserId, table.createdAt),
    check("import_runs_state_check", sql`${table.state} in (${sql.raw(IMPORT_STATES.map((state) => `'${state}'`).join(", "))})`),
    check("import_runs_counts_check", sql`${table.rowCount} >= 0 and ${table.created} >= 0 and ${table.failed} >= 0`),
  ],
);

/** What went wrong in a row: where and a code, never the value (D20). Rewritten by each check. */
export const importRunProblems = pgTable(
  "import_run_problems",
  {
    runId: uuid("run_id")
      .notNull()
      .references(() => importRuns.id, { onDelete: "cascade" }),
    rowNumber: integer("row_number").notNull(),
    columnIndex: integer("column_index"),
    code: text("code").notNull(),
  },
  (table) => [
    index("import_run_problems_run_index").on(table.runId, table.rowNumber),
    check("import_run_problems_row_check", sql`${table.rowNumber} >= 1`),
  ],
);

/** The item each created row became, so `row:N` parents resolve across batches and a restart. */
export const importRunItems = pgTable(
  "import_run_items",
  {
    runId: uuid("run_id")
      .notNull()
      .references(() => importRuns.id, { onDelete: "cascade" }),
    rowNumber: integer("row_number").notNull(),
    itemId: uuid("item_id")
      .notNull()
      .references(() => workItems.id, { onDelete: "cascade" }),
  },
  (table) => [
    primaryKey({ columns: [table.runId, table.rowNumber] }),
    uniqueIndex("import_run_items_item_unique").on(table.itemId),
  ],
);
