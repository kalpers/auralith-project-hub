import { sql } from "drizzle-orm";
import { check, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

import {
  GADGET_TYPES,
  MAX_DASHBOARD_DESCRIPTION,
  MAX_DASHBOARD_NAME,
  type GadgetType,
} from "../../modules/dashboards/dashboard-rules";
import { groups } from "./groups";
import { organizations } from "./organizations";
import { projects } from "./projects";
import { sbus } from "./sbus";
import { users } from "./users";

const list = (values: readonly string[]) => sql.raw(values.map((value) => `'${value}'`).join(", "));

/**
 * A person's dashboard (14.2, Phase 16 D14): gadgets in one to three columns. Private to its owner
 * unless shared, like a saved filter (D15). Every gadget runs under each viewer's own access.
 */
export const dashboards = pgTable(
  "dashboards",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => users.id),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    layout: integer("layout").notNull().default(2),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("dashboards_name_unique").on(table.ownerUserId, sql`lower(${table.name})`),
    check(
      "dashboards_name_check",
      sql`length(trim(${table.name})) > 0 and length(${table.name}) <= ${sql.raw(String(MAX_DASHBOARD_NAME))}`,
    ),
    check(
      "dashboards_description_check",
      sql`length(${table.description}) <= ${sql.raw(String(MAX_DASHBOARD_DESCRIPTION))}`,
    ),
    check("dashboards_layout_check", sql`${table.layout} between 1 and 3`),
  ],
);

/** Who a dashboard is shared with: a group, an SBU or a project's people (D15), as filters are. */
export const dashboardShares = pgTable(
  "dashboard_shares",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    dashboardId: uuid("dashboard_id")
      .notNull()
      .references(() => dashboards.id, { onDelete: "cascade" }),
    groupId: uuid("group_id").references(() => groups.id),
    sbuId: uuid("sbu_id").references(() => sbus.id),
    projectId: uuid("project_id").references(() => projects.id),
  },
  (table) => [
    check("dashboard_shares_target_check", sql`num_nonnulls(${table.groupId}, ${table.sbuId}, ${table.projectId}) = 1`),
    uniqueIndex("dashboard_shares_group_unique").on(table.dashboardId, table.groupId).where(sql`${table.groupId} is not null`),
    uniqueIndex("dashboard_shares_sbu_unique").on(table.dashboardId, table.sbuId).where(sql`${table.sbuId} is not null`),
    uniqueIndex("dashboard_shares_project_unique")
      .on(table.dashboardId, table.projectId)
      .where(sql`${table.projectId} is not null`),
    index("dashboard_shares_dashboard_index").on(table.dashboardId),
    index("dashboard_shares_group_index").on(table.groupId),
    index("dashboard_shares_sbu_index").on(table.sbuId),
    index("dashboard_shares_project_index").on(table.projectId),
  ],
);

/**
 * A dashboard's gadgets (14.3, D18): a type, a place, and settings checked per type on the server.
 * Settings hold IDs, choices and a note's text, never results.
 */
export const dashboardGadgets = pgTable(
  "dashboard_gadgets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    dashboardId: uuid("dashboard_id")
      .notNull()
      .references(() => dashboards.id, { onDelete: "cascade" }),
    type: text("type").$type<GadgetType>().notNull(),
    column: integer("column").notNull(),
    position: integer("position").notNull(),
    settings: jsonb("settings").notNull(),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("dashboard_gadgets_dashboard_index").on(table.dashboardId, table.column, table.position),
    check("dashboard_gadgets_type_check", sql`${table.type} in (${list(GADGET_TYPES)})`),
    check("dashboard_gadgets_column_check", sql`${table.column} between 0 and 2`),
    check("dashboard_gadgets_position_check", sql`${table.position} >= 0`),
    check(
      "dashboard_gadgets_settings_check",
      sql`jsonb_typeof(${table.settings}) = 'object' and length(${table.settings}::text) <= 20000`,
    ),
  ],
);
