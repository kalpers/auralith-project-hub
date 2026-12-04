import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

import {
  FIELD_TYPES,
  MAX_FIELD_HELP,
  MAX_FIELD_NAME,
  MAX_OPTION_NAME,
  MULTI_VALUE_TYPES,
  VALUE_COLUMN,
  type FieldType,
} from "../../modules/fields/field-rules";
import { boards } from "./boards";
import { organizations } from "./organizations";
import { projects } from "./projects";
import { users } from "./users";
import { itemTypes, workItems } from "./work-items";

const list = (values: readonly string[]) => sql.raw(values.map((value) => `'${value}'`).join(", "));

/** A custom field, per organization (7.1, 7.2, Phase 10 D1, D2). Retired, never deleted (D4). */
export const customFields = pgTable(
  "custom_fields",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    name: text("name").notNull(),
    /** Never changes (D2). */
    type: text("type").$type<FieldType>().notNull(),
    help: text("help").notNull().default(""),
    retiredAt: timestamp("retired_at", { withTimezone: true }),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("custom_fields_name_unique").on(table.organizationId, sql`lower(${table.name})`),
    // For the values' key on (field, type), so a value's column always matches its field's type.
    unique("custom_fields_id_type_unique").on(table.id, table.type),
    check("custom_fields_type_check", sql`${table.type} in (${list(FIELD_TYPES)})`),
    check(
      "custom_fields_name_check",
      sql`length(trim(${table.name})) > 0 and length(${table.name}) <= ${sql.raw(String(MAX_FIELD_NAME))}`,
    ),
    check("custom_fields_help_check", sql`length(${table.help}) <= ${sql.raw(String(MAX_FIELD_HELP))}`),
  ],
);

/** A choice field's options, in order (D3). Retired, never deleted. */
export const customFieldOptions = pgTable(
  "custom_field_options",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    fieldId: uuid("field_id")
      .notNull()
      .references(() => customFields.id),
    name: text("name").notNull(),
    position: integer("position").notNull(),
    retiredAt: timestamp("retired_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("custom_field_options_name_unique").on(table.fieldId, sql`lower(${table.name})`),
    // For the values' key on (field, option), so a value's option belongs to its field.
    unique("custom_field_options_field_id_unique").on(table.fieldId, table.id),
    check(
      "custom_field_options_name_check",
      sql`length(trim(${table.name})) > 0 and length(${table.name}) <= ${sql.raw(String(MAX_OPTION_NAME))}`,
    ),
    check("custom_field_options_position_check", sql`${table.position} >= 0`),
  ],
);

/** The fields a project uses on each item type, in order, and which are required (7.2, 7.3, D12). */
export const projectItemTypeFields = pgTable(
  "project_item_type_fields",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id),
    itemTypeId: uuid("item_type_id")
      .notNull()
      .references(() => itemTypes.id),
    fieldId: uuid("field_id")
      .notNull()
      .references(() => customFields.id),
    position: integer("position").notNull(),
    required: boolean("required").notNull().default(false),
  },
  (table) => [
    primaryKey({ columns: [table.projectId, table.itemTypeId, table.fieldId] }),
    index("project_item_type_fields_field_index").on(table.fieldId),
    check("project_item_type_fields_position_check", sql`${table.position} >= 0`),
  ],
);

/** Up to three custom fields shown on a board's cards, in order (7.4, C1, D16). */
export const boardCardFields = pgTable(
  "board_card_fields",
  {
    boardId: uuid("board_id")
      .notNull()
      .references(() => boards.id),
    fieldId: uuid("field_id")
      .notNull()
      .references(() => customFields.id),
    position: integer("position").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.boardId, table.fieldId] }),
    index("board_card_fields_field_index").on(table.fieldId),
    check("board_card_fields_position_check", sql`${table.position} between 0 and 2`),
  ],
);

/** Which typed column a value of each type uses, as a check over `field_type` (D6). */
const valueKindCheck = sql.raw(
  `case field_type ${FIELD_TYPES.map((type) => `when '${type}' then ${VALUE_COLUMN[type]} is not null`).join(" ")} else false end`,
);

/**
 * Custom field values (`README.md` 4, D6): one typed column per kind of value, exactly one set and
 * matching the field's type. Multiple choice and people hold one row per value. Values stay when a
 * field leaves a project or is retired; reads show only active fields (7.5, D11).
 */
export const workItemFieldValues = pgTable(
  "work_item_field_values",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id),
    itemId: uuid("item_id")
      .notNull()
      .references(() => workItems.id),
    fieldId: uuid("field_id").notNull(),
    fieldType: text("field_type").$type<FieldType>().notNull(),
    textValue: text("text_value"),
    numberValue: numeric("number_value", { precision: 16, scale: 4, mode: "string" }),
    dateValue: date("date_value", { mode: "string" }),
    instantValue: timestamp("instant_value", { withTimezone: true, mode: "string" }),
    optionId: uuid("option_id"),
    userId: uuid("user_id").references(() => users.id),
    booleanValue: boolean("boolean_value"),
    richValue: jsonb("rich_value"),
    richSchema: integer("rich_schema"),
  },
  (table) => [
    foreignKey({
      name: "work_item_field_values_field_fk",
      columns: [table.fieldId, table.fieldType],
      foreignColumns: [customFields.id, customFields.type],
    }),
    foreignKey({
      name: "work_item_field_values_option_fk",
      columns: [table.fieldId, table.optionId],
      foreignColumns: [customFieldOptions.fieldId, customFieldOptions.id],
    }),
    check(
      "work_item_field_values_one_check",
      sql`num_nonnulls(${table.textValue}, ${table.numberValue}, ${table.dateValue}, ${table.instantValue}, ${table.optionId}, ${table.userId}, ${table.booleanValue}, ${table.richValue}) = 1`,
    ),
    check("work_item_field_values_kind_check", valueKindCheck),
    check(
      "work_item_field_values_rich_check",
      sql`(${table.richValue} is null) = (${table.richSchema} is null)`,
    ),
    check("work_item_field_values_boolean_check", sql`${table.booleanValue} is null or ${table.booleanValue}`),
    check("work_item_field_values_type_check", sql`${table.fieldType} in (${list(FIELD_TYPES)})`),
    // One value for single-valued types; one row per option or person for the others.
    uniqueIndex("work_item_field_values_single_unique")
      .on(table.itemId, table.fieldId)
      .where(sql`${table.fieldType} not in (${list(MULTI_VALUE_TYPES)})`),
    uniqueIndex("work_item_field_values_option_unique")
      .on(table.itemId, table.fieldId, table.optionId)
      .where(sql`${table.optionId} is not null`),
    uniqueIndex("work_item_field_values_user_unique")
      .on(table.itemId, table.fieldId, table.userId)
      .where(sql`${table.userId} is not null`),
    index("work_item_field_values_item_index").on(table.itemId, table.fieldId),
    // For filters (Phase 14).
    index("work_item_field_values_text_index")
      .on(table.fieldId, sql`lower(${table.textValue})`)
      .where(sql`${table.textValue} is not null`),
    index("work_item_field_values_number_index")
      .on(table.fieldId, table.numberValue)
      .where(sql`${table.numberValue} is not null`),
    index("work_item_field_values_date_index")
      .on(table.fieldId, table.dateValue)
      .where(sql`${table.dateValue} is not null`),
    index("work_item_field_values_instant_index")
      .on(table.fieldId, table.instantValue)
      .where(sql`${table.instantValue} is not null`),
    index("work_item_field_values_option_index").on(table.optionId).where(sql`${table.optionId} is not null`),
    index("work_item_field_values_user_index").on(table.userId).where(sql`${table.userId} is not null`),
    index("work_item_field_values_boolean_index")
      .on(table.fieldId)
      .where(sql`${table.booleanValue} is not null`),
  ],
);
