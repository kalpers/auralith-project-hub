import { sql } from "drizzle-orm";
import { bigint, check, index, integer, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";

import { organizations } from "./organizations";
import { users } from "./users";
import { workItems } from "./work-items";

const organizationId = () =>
  uuid("organization_id")
    .notNull()
    .references(() => organizations.id);
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

/**
 * Bytes in storage, under a random key (Phase 11 D2, D8). Made before they are written, so nothing
 * is stored that isn't known here. Several attachments can share one (D17).
 */
export const storedObjects = pgTable(
  "stored_objects",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: organizationId(),
    key: uuid("key").notNull().defaultRandom(),
    // Null until all of it is stored.
    size: bigint("size", { mode: "number" }),
    kind: text("kind"),
    checksum: text("checksum"),
    width: integer("width"),
    height: integer("height"),
    scan: text("scan", { enum: ["none", "clean"] })
      .notNull()
      .default("none"),
    uploadedByUserId: uuid("uploaded_by_user_id")
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
  },
  (table) => [
    unique("stored_objects_key_unique").on(table.key),
    check(
      "stored_objects_complete_check",
      sql`num_nonnulls(${table.size}, ${table.kind}, ${table.checksum}) in (0, 3)`,
    ),
    check("stored_objects_size_check", sql`${table.size} >= 0`),
    check("stored_objects_scan_check", sql`${table.scan} in ('none', 'clean')`),
    index("stored_objects_created_index").on(table.createdAt),
  ],
);

/**
 * A file on a work item (10.1, Phase 11 D12 to D16). Without an item it is pending: uploaded on the
 * create form, seen only by its uploader, attached when the item is created (D18). A removed one
 * stays so history can name it (D14, D15); its bytes are let go of.
 */
export const itemAttachments = pgTable(
  "item_attachments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: organizationId(),
    itemId: uuid("item_id").references(() => workItems.id),
    storedObjectId: uuid("stored_object_id").references(() => storedObjects.id),
    name: text("name").notNull(),
    uploadedByUserId: uuid("uploaded_by_user_id")
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
    removedAt: timestamp("removed_at", { withTimezone: true }),
    removedByUserId: uuid("removed_by_user_id").references(() => users.id),
  },
  (table) => [
    check("item_attachments_name_check", sql`length(${table.name}) between 1 and 1000`),
    check(
      "item_attachments_removed_check",
      sql`(${table.removedAt} is null) = (${table.removedByUserId} is null)`,
    ),
    // Only an attached one can be removed, and only a removed one lets go of its bytes.
    check(
      "item_attachments_state_check",
      sql`(${table.removedAt} is null or ${table.itemId} is not null)
        and ((${table.storedObjectId} is null) = (${table.removedAt} is not null))`,
    ),
    index("item_attachments_item_index").on(table.itemId, table.createdAt),
    index("item_attachments_object_index").on(table.storedObjectId),
    index("item_attachments_pending_index")
      .on(table.uploadedByUserId, table.createdAt)
      .where(sql`${table.itemId} is null`),
  ],
);
