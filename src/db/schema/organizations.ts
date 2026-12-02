import { sql } from "drizzle-orm";
import { boolean, check, integer, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";

/** The installation's one organization (Phase 1 C1, D3). */
export const organizations = pgTable(
  "organizations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // Always true and unique, so an installation holds one organization.
    singleton: boolean("singleton").notNull().default(true),
    name: text("name").notNull(),
    // Everyone must use two-step sign-in (16.1, Phase 2 D12).
    requireTwoStep: boolean("require_two_step").notNull().default(false),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => sql`now()`),
  },
  (table) => [
    unique("organizations_singleton_unique").on(table.singleton),
    check("organizations_singleton_check", sql`${table.singleton}`),
    check("organizations_name_check", sql`length(trim(${table.name})) > 0`),
  ],
);
