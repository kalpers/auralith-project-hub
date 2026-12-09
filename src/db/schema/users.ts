import { sql } from "drizzle-orm";
import { check, integer, pgTable, text, timestamp, unique, uuid, type AnyPgColumn } from "drizzle-orm/pg-core";

import { storedObjects } from "./files";
import { organizations } from "./organizations";

export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    // Lowercase. Null once anonymized.
    email: text("email"),
    name: text("name").notNull(),
    status: text("status", { enum: ["invited", "active", "deactivated", "anonymized"] })
      .notNull()
      .default("invited"),
    passwordHash: text("password_hash"),
    failedAttempts: integer("failed_attempts").notNull().default(0),
    // Locks since the last successful sign-in or reset. Each one lasts longer.
    lockCount: integer("lock_count").notNull().default(0),
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
    // Light, dark or the device's choice (Phase 3, D2, D17). A display choice: no version bump.
    appearance: text("appearance", { enum: ["system", "light", "dark"] })
      .notNull()
      .default("system"),
    // A plain-text job title, shown on the profile (Phase 17 D13).
    title: text("title"),
    // The profile photo's bytes, through a stored object (Phase 17 D14). All three or none.
    photoObjectId: uuid("photo_object_id").references((): AnyPgColumn => storedObjects.id),
    photoKind: text("photo_kind"),
    photoChangedAt: timestamp("photo_changed_at", { withTimezone: true }),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => sql`now()`),
  },
  (table) => [
    unique("users_email_unique").on(table.email),
    check("users_email_check", sql`${table.email} = lower(trim(${table.email}))`),
    check("users_name_check", sql`length(trim(${table.name})) > 0`),
    check(
      "users_status_check",
      sql`${table.status} in ('invited', 'active', 'deactivated', 'anonymized')`,
    ),
    check(
      "users_anonymized_check",
      sql`(${table.status} = 'anonymized') = (${table.email} is null) and (${table.status} <> 'anonymized' or ${table.passwordHash} is null)`,
    ),
    check(
      "users_password_check",
      sql`${table.status} <> 'active' or ${table.passwordHash} is not null`,
    ),
    check(
      "users_title_check",
      sql`${table.title} is null or char_length(${table.title}) between 1 and 100`,
    ),
    check(
      "users_photo_check",
      sql`num_nonnulls(${table.photoObjectId}, ${table.photoKind}, ${table.photoChangedAt}) in (0, 3) and (${table.photoKind} is null or ${table.photoKind} in ('image/png', 'image/jpeg', 'image/webp'))`,
    ),
    check("users_appearance_check", sql`${table.appearance} in ('system', 'light', 'dark')`),
    check(
      "users_attempts_check",
      sql`${table.failedAttempts} >= 0 and ${table.lockCount} >= 0`,
    ),
  ],
);
