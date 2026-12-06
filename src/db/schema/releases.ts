import { sql } from "drizzle-orm";
import {
  check,
  date,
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
  MAX_RELEASE_DESCRIPTION,
  MAX_RELEASE_NAME,
  VERSION_KINDS,
  VERSION_STATES,
  type VersionKind,
  type VersionState,
} from "../../modules/releases/release-rules";
import { organizations } from "./organizations";
import { projects } from "./projects";
import { users } from "./users";
import { workItems } from "./work-items";

const list = (values: readonly string[]) => sql.raw(values.map((value) => `'${value}'`).join(", "));
const nameCheck = (column: unknown) =>
  sql`length(trim(${column})) > 0 and length(${column}) <= ${sql.raw(String(MAX_RELEASE_NAME))}`;
const descriptionCheck = (column: unknown) => sql`length(${column}) <= ${sql.raw(String(MAX_RELEASE_DESCRIPTION))}`;

/**
 * A project's components (1.5, Phase 15 D1 to D5): named groups of items, each with an optional
 * default assignee. A deleted one was unused; it stays so history can still name it (D5).
 */
export const projectComponents = pgTable(
  "project_components",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    /** Given to new items with no assignee (D3), while they can still be assigned. */
    defaultAssigneeUserId: uuid("default_assignee_user_id").references(() => users.id),
    version: integer("version").notNull().default(1),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("project_components_name_unique")
      .on(table.projectId, sql`lower(${table.name})`)
      .where(sql`${table.deletedAt} is null`),
    index("project_components_project_index").on(table.projectId),
    check("project_components_name_check", nameCheck(table.name)),
    check("project_components_description_check", descriptionCheck(table.description)),
  ],
);

/**
 * A project's versions (13.1, Phase 15 D6 to D9). Unreleased, released or archived; `released_at`
 * is set exactly while released or archived. A deleted one was unused, kept for history (D8).
 */
export const projectVersions = pgTable(
  "project_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    startDate: date("start_date", { mode: "string" }),
    releaseDate: date("release_date", { mode: "string" }),
    state: text("state").$type<VersionState>().notNull().default("unreleased"),
    /** When it was released (13.3), kept while archived. */
    releasedAt: timestamp("released_at", { withTimezone: true }),
    version: integer("version").notNull().default(1),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("project_versions_name_unique")
      .on(table.projectId, sql`lower(${table.name})`)
      .where(sql`${table.deletedAt} is null`),
    index("project_versions_project_index").on(table.projectId, table.state),
    check("project_versions_name_check", nameCheck(table.name)),
    check("project_versions_description_check", descriptionCheck(table.description)),
    check("project_versions_state_check", sql`${table.state} in (${list(VERSION_STATES)})`),
    check(
      "project_versions_dates_check",
      sql`${table.startDate} is null or ${table.releaseDate} is null or ${table.startDate} <= ${table.releaseDate}`,
    ),
    check(
      "project_versions_released_check",
      sql`(${table.state} = 'unreleased') = (${table.releasedAt} is null)`,
    ),
  ],
);

/** An item's components (2.3, D4). Same project, checked by the commands. */
export const workItemComponents = pgTable(
  "work_item_components",
  {
    itemId: uuid("item_id")
      .notNull()
      .references(() => workItems.id),
    componentId: uuid("component_id")
      .notNull()
      .references(() => projectComponents.id),
  },
  (table) => [
    primaryKey({ columns: [table.itemId, table.componentId] }),
    index("work_item_components_component_index").on(table.componentId),
  ],
);

/** An item's fix and affects versions (13.2, D10). Epics and standard items only (D11). */
export const workItemVersions = pgTable(
  "work_item_versions",
  {
    itemId: uuid("item_id")
      .notNull()
      .references(() => workItems.id),
    versionId: uuid("version_id")
      .notNull()
      .references(() => projectVersions.id),
    kind: text("kind").$type<VersionKind>().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.itemId, table.versionId, table.kind] }),
    index("work_item_versions_version_index").on(table.versionId, table.kind),
    check("work_item_versions_kind_check", sql`${table.kind} in (${list(VERSION_KINDS)})`),
  ],
);
