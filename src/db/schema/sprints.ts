import { sql } from "drizzle-orm";
import { check, date, index, integer, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

import {
  MAX_SPRINT_DAYS,
  MAX_SPRINT_GOAL,
  MAX_SPRINT_NAME,
  SPRINT_STATES,
  type SprintState,
} from "../../modules/sprints/sprint-rules";
import { organizations } from "./organizations";
import { projects } from "./projects";

const list = (values: readonly string[]) => sql.raw(values.map((value) => `'${value}'`).join(", "));

/**
 * A project's sprints (5.2, Phase 8 D1): several planned, at most one active, and completed ones
 * kept for history and reports. `version` guards edits, starting and completing. A deleted sprint
 * was planned; it stays so history can still name it (D7).
 */
export const sprints = pgTable(
  "sprints",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id),
    name: text("name").notNull(),
    goal: text("goal").notNull().default(""),
    state: text("state").$type<SprintState>().notNull().default("planned"),
    /** Calendar days the team plans for; both set or neither, and both once it starts. */
    startDate: date("start_date", { mode: "string" }),
    endDate: date("end_date", { mode: "string" }),
    /** When it really started and completed, for reports (C4). */
    startedAt: timestamp("started_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    /** Order among planned sprints, smallest first. */
    position: integer("position").notNull(),
    version: integer("version").notNull().default(1),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("sprints_one_active_unique")
      .on(table.projectId)
      .where(sql`${table.state} = 'active'`),
    index("sprints_project_index").on(table.projectId, table.state, table.position),
    check("sprints_state_check", sql`${table.state} in (${list(SPRINT_STATES)})`),
    check(
      "sprints_name_check",
      sql`length(trim(${table.name})) > 0 and length(${table.name}) <= ${sql.raw(String(MAX_SPRINT_NAME))}`,
    ),
    check("sprints_goal_check", sql`length(${table.goal}) <= ${sql.raw(String(MAX_SPRINT_GOAL))}`),
    check(
      "sprints_dates_check",
      sql`(${table.startDate} is null) = (${table.endDate} is null) and (${table.startDate} is null or ${table.endDate} between ${table.startDate} and ${table.startDate} + ${sql.raw(String(MAX_SPRINT_DAYS))})`,
    ),
    check(
      "sprints_lifecycle_check",
      sql`(${table.state} = 'planned' and ${table.startedAt} is null and ${table.completedAt} is null)
        or (${table.state} = 'active' and ${table.startedAt} is not null and ${table.completedAt} is null and ${table.startDate} is not null)
        or (${table.state} = 'completed' and ${table.startedAt} is not null and ${table.completedAt} is not null and ${table.startDate} is not null)`,
    ),
    check("sprints_deleted_check", sql`${table.deletedAt} is null or ${table.state} = 'planned'`),
  ],
);
