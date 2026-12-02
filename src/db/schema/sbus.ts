import { sql } from "drizzle-orm";
import { check, index, integer, pgTable, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";

import { organizations } from "./organizations";
import { users } from "./users";

export const sbus = pgTable(
  "sbus",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    name: text("name").notNull(),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => sql`now()`),
  },
  (table) => [
    uniqueIndex("sbus_name_unique").on(table.organizationId, sql`lower(${table.name})`),
    check("sbus_name_check", sql`length(trim(${table.name})) > 0`),
  ],
);

export const sbuMemberships = pgTable(
  "sbu_memberships",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    sbuId: uuid("sbu_id")
      .notNull()
      .references(() => sbus.id),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    role: text("role", { enum: ["member", "admin"] }).notNull().default("member"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("sbu_memberships_unique").on(table.sbuId, table.userId),
    check("sbu_memberships_role_check", sql`${table.role} in ('member', 'admin')`),
    index("sbu_memberships_user_index").on(table.userId),
  ],
);
