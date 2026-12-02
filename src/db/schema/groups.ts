import { sql } from "drizzle-orm";
import { check, index, integer, pgTable, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";

import { organizations } from "./organizations";
import { sbus } from "./sbus";
import { users } from "./users";

export const groups = pgTable(
  "groups",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    // Null for an organization group.
    sbuId: uuid("sbu_id").references(() => sbus.id),
    name: text("name").notNull(),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => sql`now()`),
  },
  (table) => [
    uniqueIndex("groups_organization_name_unique")
      .on(table.organizationId, sql`lower(${table.name})`)
      .where(sql`${table.sbuId} is null`),
    uniqueIndex("groups_sbu_name_unique")
      .on(table.sbuId, sql`lower(${table.name})`)
      .where(sql`${table.sbuId} is not null`),
    check("groups_name_check", sql`length(trim(${table.name})) > 0`),
  ],
);

export const groupMemberships = pgTable(
  "group_memberships",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    groupId: uuid("group_id")
      .notNull()
      .references(() => groups.id),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("group_memberships_unique").on(table.groupId, table.userId),
    index("group_memberships_user_index").on(table.userId),
  ],
);
