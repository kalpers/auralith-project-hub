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
    // The largest upload, set by organization admins (10.2, Phase 11 D7).
    maxUploadMegabytes: integer("max_upload_megabytes").notNull().default(100),
    // An IANA name, for due date reminders (Phase 13 C2, D25). Checked in the app, not here,
    // because the list of zones changes with the server's time zone data.
    timeZone: text("time_zone").notNull().default("UTC"),
    // How full-text search reads words (Phase 14 D12): "english" or "simple".
    searchLanguage: text("search_language").notNull().default("english"),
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
    check(
      "organizations_max_upload_check",
      sql`${table.maxUploadMegabytes} between 1 and 500`,
    ),
    check("organizations_time_zone_check", sql`length(${table.timeZone}) between 1 and 64`),
    check("organizations_search_language_check", sql`${table.searchLanguage} in ('english', 'simple')`),
  ],
);
