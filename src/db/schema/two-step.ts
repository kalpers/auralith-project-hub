import { bigint, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";

import { organizations } from "./organizations";
import { users } from "./users";

export const twoStepCredentials = pgTable(
  "two_step_credentials",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    encryptedSecret: text("encrypted_secret").notNull(),
    // Not in force until confirmed with a first code.
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
    // The last accepted 30-second step, so a code can't be used twice.
    lastTimeStep: bigint("last_time_step", { mode: "number" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [unique("two_step_credentials_user_unique").on(table.userId)],
);

export const twoStepRecoveryCodes = pgTable(
  "two_step_recovery_codes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    codeHash: text("code_hash").notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [unique("two_step_recovery_codes_unique").on(table.userId, table.codeHash)],
);
