import { sql } from "drizzle-orm";
import {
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
  ADJUSTABLE_ROLES,
  ESTIMATE_UNITS,
  PROJECT_COLORS,
  PROJECT_ROLES,
  PROJECT_TEMPLATES,
  ROLE_OPTIONS,
} from "../../modules/permissions/project-permissions";
import { groups } from "./groups";
import { organizations } from "./organizations";
import { sbus } from "./sbus";
import { users } from "./users";

const list = (values: readonly string[]) => sql.raw(values.map((value) => `'${value}'`).join(", "));

/** A project in one SBU (1.1, 1.2, Phase 4 D10 to D14). */
export const projects = pgTable(
  "projects",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    sbuId: uuid("sbu_id")
      .notNull()
      .references(() => sbus.id),
    key: text("key").notNull(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    leadUserId: uuid("lead_user_id")
      .notNull()
      .references(() => users.id),
    color: text("color", { enum: PROJECT_COLORS }).notNull(),
    // Applied by the phases that build workflows, item types, boards and sprints (Phase 4 C3).
    template: text("template", { enum: PROJECT_TEMPLATES }).notNull(),
    /** Story points or hours (5.5, Phase 8 D15). */
    estimateUnit: text("estimate_unit", { enum: ESTIMATE_UNITS }).notNull().default("points"),
    /** The last item number given out; never reused (2.2, Phase 5 D3). Not part of `version`. */
    itemCounter: integer("item_counter").notNull().default(0),
    version: integer("version").notNull().default(1),
    /** Set while archived: read only and hidden from pickers (1.6, Phase 18 D2, D23). */
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    archivedByUserId: uuid("archived_by_user_id").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => sql`now()`),
  },
  (table) => [
    check(
      "projects_archived_check",
      sql`(${table.archivedAt} is null) = (${table.archivedByUserId} is null)`,
    ),
    uniqueIndex("projects_key_unique").on(table.organizationId, table.key),
    uniqueIndex("projects_sbu_name_unique").on(table.sbuId, sql`lower(${table.name})`),
    check("projects_key_check", sql`${table.key} ~ '^[A-Z]{2,10}$'`),
    check(
      "projects_name_check",
      sql`length(trim(${table.name})) > 0 and length(${table.name}) <= 80`,
    ),
    check("projects_description_check", sql`length(${table.description}) <= 2000`),
    check("projects_color_check", sql`${table.color} in (${list(PROJECT_COLORS)})`),
    check("projects_template_check", sql`${table.template} in (${list(PROJECT_TEMPLATES)})`),
    check("projects_estimate_unit_check", sql`${table.estimateUnit} in (${list(ESTIMATE_UNITS)})`),
  ],
);

/**
 * Keys a project had before a change (1.7, Phase 18 D7). Never reused: the old key resolves to the
 * project, for anyone who can browse it, and no other project may take it.
 */
export const projectKeyHistory = pgTable(
  "project_key_history",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id),
    oldKey: text("old_key").notNull(),
    changedAt: timestamp("changed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("project_key_history_key_unique").on(table.organizationId, table.oldKey),
    index("project_key_history_project_index").on(table.projectId),
    check("project_key_history_key_check", sql`${table.oldKey} ~ '^[A-Z]{2,10}$'`),
  ],
);

/** A role on a project, held by one person, group or SBU (12.3, D19). */
export const projectRoleGrants = pgTable(
  "project_role_grants",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id),
    role: text("role", { enum: PROJECT_ROLES }).notNull(),
    userId: uuid("user_id").references(() => users.id),
    groupId: uuid("group_id").references(() => groups.id),
    sbuId: uuid("sbu_id").references(() => sbus.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("project_role_grants_role_check", sql`${table.role} in (${list(PROJECT_ROLES)})`),
    check(
      "project_role_grants_principal_check",
      sql`num_nonnulls(${table.userId}, ${table.groupId}, ${table.sbuId}) = 1`,
    ),
    uniqueIndex("project_role_grants_user_unique").on(table.projectId, table.userId),
    uniqueIndex("project_role_grants_group_unique").on(table.projectId, table.groupId),
    uniqueIndex("project_role_grants_sbu_unique").on(table.projectId, table.sbuId),
    index("project_role_grants_user_index").on(table.userId),
    index("project_role_grants_group_index").on(table.groupId),
    index("project_role_grants_sbu_index").on(table.sbuId),
  ],
);

/**
 * What Viewer and Member hold on a project, besides browse, as its admins adjusted them (D18).
 * Administrator always holds every permission, so it has no rows.
 */
export const projectRolePermissions = pgTable(
  "project_role_permissions",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id),
    role: text("role", { enum: ADJUSTABLE_ROLES }).notNull(),
    permission: text("permission").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.projectId, table.role, table.permission] }),
    check(
      "project_role_permissions_check",
      sql`(${table.role} = 'viewer' and ${table.permission} in (${list(ROLE_OPTIONS.viewer)})) or (${table.role} = 'member' and ${table.permission} in (${list(ROLE_OPTIONS.member)}))`,
    ),
  ],
);
