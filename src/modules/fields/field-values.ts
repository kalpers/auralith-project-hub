import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";

import type { Database } from "@/db";
import {
  customFieldOptions,
  customFields,
  projectItemTypeFields,
  users,
  workItemFieldValues,
  workItems,
} from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import { withTransaction, type Transaction } from "@/infrastructure/transactions/with-transaction";
import { settleImages } from "@/modules/files/attachments";
import { announceItemChange } from "@/modules/live-updates/live-events";
import type { Actor } from "@/modules/permissions/authorize";
import { holdsOnItem, requireItemPermission, type AuthorizedItem } from "@/modules/permissions/item-access";
import { holdsOnProject, requireProjectPermission } from "@/modules/permissions/project-access";
import { CONTENT_SCHEMA, readRichText, type RichText } from "@/modules/work-items/content";
import { writeHistory, type HistoryEntry } from "@/modules/work-items/history";

import {
  cardText,
  hasOptions,
  isMultiValue,
  missingRequired,
  parseFieldValue,
  sameValue,
  type ActiveField,
  type FieldType,
  type FieldValue,
} from "./field-rules";

/**
 * The fields active on one item type of a project, in order (7.2, D11, D12): chosen for the type
 * and not retired. Only these fields' values are ever shown, so removing or retiring a field hides
 * its values without deleting them (7.5).
 */
export async function activeFields(tx: Transaction, projectId: string, itemTypeId: string): Promise<ActiveField[]> {
  return tx
    .select({
      id: customFields.id,
      name: customFields.name,
      type: customFields.type,
      help: customFields.help,
      required: projectItemTypeFields.required,
    })
    .from(projectItemTypeFields)
    .innerJoin(customFields, eq(customFields.id, projectItemTypeFields.fieldId))
    .where(
      and(
        eq(projectItemTypeFields.projectId, projectId),
        eq(projectItemTypeFields.itemTypeId, itemTypeId),
        isNull(customFields.retiredAt),
      ),
    )
    .orderBy(asc(projectItemTypeFields.position), asc(sql`lower(${customFields.name})`));
}

/** Stored values of these fields on these items, by item and field (D6). Callers choose the fields. */
export async function readFieldValues(
  tx: Transaction,
  itemIds: readonly string[],
  fieldIds: readonly string[],
): Promise<Map<string, Record<string, FieldValue>>> {
  const result = new Map<string, Record<string, FieldValue>>();
  if (itemIds.length === 0 || fieldIds.length === 0) return result;
  const rows = await tx
    .select({
      itemId: workItemFieldValues.itemId,
      fieldId: workItemFieldValues.fieldId,
      type: workItemFieldValues.fieldType,
      text: workItemFieldValues.textValue,
      number: workItemFieldValues.numberValue,
      date: workItemFieldValues.dateValue,
      // As an ISO string in UTC, whatever the session's time zone.
      instant: sql<
        string | null
      >`to_char(${workItemFieldValues.instantValue} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`,
      optionId: workItemFieldValues.optionId,
      userId: workItemFieldValues.userId,
      rich: workItemFieldValues.richValue,
      richSchema: workItemFieldValues.richSchema,
    })
    .from(workItemFieldValues)
    .where(and(inArray(workItemFieldValues.itemId, [...itemIds]), inArray(workItemFieldValues.fieldId, [...fieldIds])));
  for (const row of rows) {
    const values = result.get(row.itemId) ?? {};
    result.set(row.itemId, values);
    const one = (): FieldValue => {
      switch (row.type) {
        case "short-text":
        case "url":
          return row.text;
        case "number":
          return parseFieldValue("number", row.number) as FieldValue;
        case "date":
          return row.date;
        case "date-time":
          return row.instant;
        case "single-choice":
          return row.optionId;
        case "person":
          return row.userId;
        case "checkbox":
          return true;
        case "long-text":
          return readRichText(row.richSchema, row.rich);
        default:
          return null;
      }
    };
    if (isMultiValue(row.type)) {
      const id = row.type === "people" ? row.userId! : row.optionId!;
      values[row.fieldId] = [...((values[row.fieldId] as string[] | undefined) ?? []), id].sort();
    } else values[row.fieldId] = one();
  }
  return result;
}

/** Replaces one field's value on an item. Null removes it. */
async function writeFieldValue(
  tx: Transaction,
  item: { id: string; organizationId: string },
  field: { id: string; type: FieldType },
  value: FieldValue,
): Promise<void> {
  await tx
    .delete(workItemFieldValues)
    .where(and(eq(workItemFieldValues.itemId, item.id), eq(workItemFieldValues.fieldId, field.id)));
  if (value === null) return;
  const base = { organizationId: item.organizationId, itemId: item.id, fieldId: field.id, fieldType: field.type };
  const one = (() => {
    switch (field.type) {
      case "short-text":
      case "url":
        return [{ ...base, textValue: value as string }];
      case "number":
        return [{ ...base, numberValue: value as string }];
      case "date":
        return [{ ...base, dateValue: value as string }];
      case "date-time":
        return [{ ...base, instantValue: value as string }];
      case "single-choice":
        return [{ ...base, optionId: value as string }];
      case "multiple-choice":
        return (value as string[]).map((optionId) => ({ ...base, optionId }));
      case "person":
        return [{ ...base, userId: value as string }];
      case "people":
        return (value as string[]).map((userId) => ({ ...base, userId }));
      case "checkbox":
        return [{ ...base, booleanValue: true }];
      case "long-text":
        return [{ ...base, richValue: value as RichText, richSchema: CONTENT_SCHEMA }];
    }
  })();
  await tx.insert(workItemFieldValues).values(one);
}

const asList = (value: FieldValue): string[] =>
  value === null ? [] : Array.isArray(value) ? value : [value as string];

/**
 * Checks a new value's options and people against the database (D3, D8). Options must belong to the
 * field and be active, unless the item already has them. People must be active and able to view the
 * item, unless already chosen. With no item yet, people who can browse the project (checked again
 * once the item exists).
 */
async function checkReferences(
  tx: Transaction,
  field: { id: string; type: FieldType },
  value: FieldValue,
  current: FieldValue,
  where: { itemId: string } | { projectId: string },
): Promise<void> {
  const kept = new Set(asList(current));
  const added = asList(value).filter((id) => !kept.has(id));
  if (added.length === 0) return;
  if (hasOptions(field.type)) {
    const found = await tx
      .select({ id: customFieldOptions.id })
      .from(customFieldOptions)
      .where(
        and(
          eq(customFieldOptions.fieldId, field.id),
          inArray(customFieldOptions.id, added),
          isNull(customFieldOptions.retiredAt),
        ),
      );
    if (found.length !== added.length) throw new AppError("validation_failed");
  }
  if (field.type === "person" || field.type === "people") {
    const found = await tx
      .select({ id: users.id })
      .from(users)
      .where(
        and(
          inArray(users.id, added),
          eq(users.status, "active"),
          "itemId" in where
            ? holdsOnItem(sql`${users.id}`, where.itemId, "project.browse")
            : holdsOnProject(sql`${users.id}`, where.projectId, "project.browse"),
        ),
      )
      .for("share");
    if (found.length !== added.length) throw new AppError("validation_failed");
  }
}

/**
 * A new item's custom field values (7.3, D14), in its creating transaction, after its restriction:
 * only fields active on its type, every required one filled, each value checked. Unknown fields are
 * refused.
 */
export async function writeNewItemFields(
  tx: Transaction,
  item: { id: string; organizationId: string; projectId: string; itemTypeId: string },
  input: Readonly<Record<string, unknown>>,
  /** Points long text's images at the new item's attachments (Phase 11 D17, D18). */
  settle: (doc: RichText | null) => Promise<RichText | null>,
): Promise<void> {
  const fields = await activeFields(tx, item.projectId, item.itemTypeId);
  const byId = new Map(fields.map((field) => [field.id, field]));
  const values: Record<string, FieldValue> = {};
  for (const [fieldId, raw] of Object.entries(input)) {
    const field = byId.get(fieldId);
    if (!field) throw new AppError("validation_failed");
    let value = parseFieldValue(field.type, raw);
    if (value === undefined) throw new AppError("validation_failed");
    if (field.type === "long-text") value = await settle(value as RichText | null);
    values[fieldId] = value;
  }
  if (missingRequired(fields, values).length > 0) throw new AppError("validation_failed");
  for (const field of fields) {
    const value = values[field.id] ?? null;
    if (value === null) continue;
    await checkReferences(tx, field, value, null, { itemId: item.id });
    await writeFieldValue(tx, item, field, value);
  }
}

/** People named by values, with whether each is still active (D8). */
async function peopleNamed(tx: Transaction, ids: string[]) {
  if (ids.length === 0) return {};
  const rows = await tx
    .select({ id: users.id, name: users.name, status: users.status })
    .from(users)
    .where(inArray(users.id, [...new Set(ids)]));
  return Object.fromEntries(rows.map((row) => [row.id, { name: row.name, active: row.status === "active" }])) as Record<
    string,
    { name: string; active: boolean }
  >;
}

const peopleIn = (fields: readonly { type: FieldType }[], values: readonly FieldValue[]) =>
  fields.flatMap((field, index) =>
    field.type === "person" || field.type === "people" ? asList(values[index]) : [],
  );

/**
 * An item's custom fields for its screen (7.2, D11, D17): the active ones in order, each with its
 * value, its options (active ones, and retired ones the value holds), and the people values name.
 * Called by the item read after it has checked the reader may view the item.
 */
export async function itemFieldsView(
  tx: Transaction,
  item: { id: string; projectId: string; itemTypeId: string },
) {
  const fields = await activeFields(tx, item.projectId, item.itemTypeId);
  const values = (await readFieldValues(tx, [item.id], fields.map((field) => field.id))).get(item.id) ?? {};
  const choiceIds = fields.filter((field) => hasOptions(field.type)).map((field) => field.id);
  const options =
    choiceIds.length === 0
      ? []
      : await tx
          .select({
            id: customFieldOptions.id,
            fieldId: customFieldOptions.fieldId,
            name: customFieldOptions.name,
            retired: sql<boolean>`${customFieldOptions.retiredAt} is not null`,
          })
          .from(customFieldOptions)
          .where(inArray(customFieldOptions.fieldId, choiceIds))
          .orderBy(asc(customFieldOptions.position), asc(customFieldOptions.id));
  const shown = fields.map((field) => values[field.id] ?? null);
  return {
    fields: fields.map((field, index) => {
      const held = new Set(asList(shown[index]));
      return {
        ...field,
        value: shown[index],
        options: options
          .filter((option) => option.fieldId === field.id && (!option.retired || held.has(option.id)))
          .map(({ id, name, retired }) => ({ id, name, retired })),
      };
    }),
    people: await peopleNamed(tx, peopleIn(fields, shown)),
  };
}

export type ItemFieldsView = Awaited<ReturnType<typeof itemFieldsView>>;

/**
 * The fields a new item of each type gets, for the create form (D17): active fields per type with
 * their active options.
 */
export async function createFormFields(tx: Transaction, projectId: string, itemTypeIds: string[]) {
  const byType: Record<string, (ActiveField & { options: { id: string; name: string }[] })[]> = {};
  for (const typeId of itemTypeIds) {
    const fields = await activeFields(tx, projectId, typeId);
    const choiceIds = fields.filter((field) => hasOptions(field.type)).map((field) => field.id);
    const options =
      choiceIds.length === 0
        ? []
        : await tx
            .select({ id: customFieldOptions.id, fieldId: customFieldOptions.fieldId, name: customFieldOptions.name })
            .from(customFieldOptions)
            .where(and(inArray(customFieldOptions.fieldId, choiceIds), isNull(customFieldOptions.retiredAt)))
            .orderBy(asc(customFieldOptions.position), asc(customFieldOptions.id));
    byType[typeId] = fields.map((field) => ({
      ...field,
      options: options.filter((option) => option.fieldId === field.id).map(({ id, name }) => ({ id, name })),
    }));
  }
  return byType;
}

/** `imagesLeftOut`: images of items the person can't see, left out of long text (Phase 11 D17). */
export type FieldValueSaveResult =
  | { outcome: "saved"; imagesLeftOut?: number }
  | { outcome: "conflict"; current: FieldValue };

/**
 * Saves one custom field of an item (D9): `items.edit` on the item, the field active on its type,
 * and the value this screen last showed still current, else the current value comes back (2.9). A
 * required value can't be cleared (D14). Kept in history with the field's ID (D10).
 */
export async function setItemFieldValue(
  database: Database,
  actor: Actor | null,
  input: { itemId: string; fieldId: string; shown: unknown; value: unknown },
): Promise<FieldValueSaveResult> {
  return withTransaction(database, async (tx) => {
    const authorized = await requireItemPermission(tx, actor, { id: input.itemId }, "items.edit", { lock: true });
    const { user, item, project } = authorized;
    const field = (await activeFields(tx, project.id, item.itemTypeId)).find((f) => f.id === input.fieldId);
    if (!field) throw new AppError("validation_failed");
    const current = (await readFieldValues(tx, [item.id], [field.id])).get(item.id)?.[field.id] ?? null;
    if (!sameValue(field.type, input.shown, current)) return { outcome: "conflict", current };
    const { entry, imagesLeftOut } = await changeCustomFieldValue(tx, authorized, field, current, input.value);
    if (entry) {
      await writeHistory(tx, item, user.id, [entry]);
      await announceItemChange(tx, { projectId: project.id, itemId: item.id, parentId: item.parentId, change: "updated" });
    }
    return { outcome: "saved" as const, ...(imagesLeftOut > 0 && { imagesLeftOut }) };
  });
}

/**
 * Checks and writes one custom field of an item locked and authorized with "edit items", with the
 * field active on its type, as a save on the item screen does. Returns its history entry, or null
 * when nothing changed. The caller writes history and announces it. Bulk edit uses it too (Phase 14
 * D27).
 */
export async function changeCustomFieldValue(
  tx: Transaction,
  authorized: AuthorizedItem,
  field: ActiveField,
  current: FieldValue,
  value: unknown,
): Promise<{ entry: HistoryEntry | null; imagesLeftOut: number }> {
  const { user, item, permissions } = authorized;
  const input = { value };
  {
    let next = parseFieldValue(field.type, input.value);
    if (next === undefined) throw new AppError("validation_failed");
    let imagesLeftOut = 0;
    if (field.type === "long-text") {
      const settled = await settleImages(tx, { item, userId: user.id, permissions }, next as RichText | null);
      next = settled.doc;
      imagesLeftOut = settled.leftOut;
    }
    if (next === null && field.required && field.type !== "checkbox") throw new AppError("validation_failed");
    if (sameValue(field.type, next, current)) return { entry: null, imagesLeftOut };
    await checkReferences(tx, field, next, current, { itemId: item.id });
    await writeFieldValue(tx, item, field, next);
    await tx
      .update(workItems)
      .set({ version: sql`${workItems.version} + 1`, updatedAt: sql`now()` })
      .where(eq(workItems.id, item.id));
    const entry: HistoryEntry = {
      field: "custom-field",
      from: { fieldId: field.id, value: current },
      to: { fieldId: field.id, value: next },
    };
    return { entry, imagesLeftOut };
  }
}

/** A search text as a `like` pattern, or null when it is too short. */
function searchPattern(query: string): string | null {
  const text = query.trim();
  if ([...text].length < 2) return null;
  return `%${text.toLowerCase().replace(/[\\%_]/g, "\\$&")}%`;
}

/**
 * People a person or people field may name, by name (D8): active people who can view the item, or
 * for a new item, who can browse the project. For people who may edit the item or create items
 * there. Names only, at most 10.
 */
export async function findFieldPeople(
  database: Database,
  actor: Actor | null,
  input: { projectId: string; itemId?: string; query: string },
) {
  return withTransaction(database, async (tx) => {
    const { project } = input.itemId
      ? await requireItemPermission(tx, actor, { id: input.itemId }, "items.edit")
      : await requireProjectPermission(tx, actor, { id: input.projectId }, "items.create");
    if (project.id !== input.projectId) throw new AppError("not_found");
    const pattern = searchPattern(input.query);
    if (!pattern) return [];
    return tx
      .select({ id: users.id, name: users.name })
      .from(users)
      .where(
        and(
          eq(users.organizationId, project.organizationId),
          eq(users.status, "active"),
          sql`lower(${users.name}) like ${pattern}`,
          input.itemId
            ? holdsOnItem(sql`${users.id}`, input.itemId, "project.browse")
            : holdsOnProject(sql`${users.id}`, project.id, "project.browse"),
        ),
      )
      .orderBy(asc(sql`lower(${users.name})`), asc(users.id))
      .limit(10);
  });
}

export type CardField = { id: string; name: string; type: FieldType; text: string; people: string[] };

/**
 * The chosen card fields' values on board cards (7.4, C1, D16): only fields active on each card's
 * type, only cards with a value. Called by the board read, whose cards the reader can already view.
 */
export async function cardFieldValues(
  tx: Transaction,
  projectId: string,
  cardFieldIds: readonly string[],
  cards: readonly { id: string; typeId: string }[],
): Promise<Map<string, CardField[]>> {
  const result = new Map<string, CardField[]>();
  if (cardFieldIds.length === 0 || cards.length === 0) return result;
  const fields = await tx
    .select({ id: customFields.id, name: customFields.name, type: customFields.type })
    .from(customFields)
    .where(and(inArray(customFields.id, [...cardFieldIds]), isNull(customFields.retiredAt)));
  const byId = new Map(fields.map((field) => [field.id, field]));
  const onTypes = await tx
    .select({ typeId: projectItemTypeFields.itemTypeId, fieldId: projectItemTypeFields.fieldId })
    .from(projectItemTypeFields)
    .where(and(eq(projectItemTypeFields.projectId, projectId), inArray(projectItemTypeFields.fieldId, [...cardFieldIds])));
  const active = new Set(onTypes.map((row) => `${row.typeId}:${row.fieldId}`));
  const values = await readFieldValues(
    tx,
    cards.map((card) => card.id),
    fields.map((field) => field.id),
  );
  const all = [...values.values()];
  const optionIds = fields
    .filter((field) => hasOptions(field.type))
    .flatMap((field) => all.flatMap((record) => asList(record[field.id] ?? null)));
  const personIds = fields
    .filter((field) => field.type === "person" || field.type === "people")
    .flatMap((field) => all.flatMap((record) => asList(record[field.id] ?? null)));
  const optionRows =
    optionIds.length === 0
      ? []
      : await tx
          .select({ id: customFieldOptions.id, name: customFieldOptions.name })
          .from(customFieldOptions)
          .where(inArray(customFieldOptions.id, [...new Set(optionIds)]))
          .orderBy(asc(customFieldOptions.position), asc(customFieldOptions.id));
  const options = Object.fromEntries(optionRows.map((option) => [option.id, option.name]));
  const people = Object.fromEntries(
    Object.entries(await peopleNamed(tx, personIds)).map(([id, person]) => [id, person.name]),
  );
  // Values are stored in ID order; cards list options in the field's order and people by name.
  const optionRank = new Map(optionRows.map((option, index) => [option.id, index]));
  const inOrder = (type: FieldType, value: FieldValue): FieldValue => {
    if (!Array.isArray(value)) return value;
    if (type === "multiple-choice") {
      return [...value].sort((a, b) => (optionRank.get(a) ?? 0) - (optionRank.get(b) ?? 0));
    }
    if (type === "people") {
      return [...value].sort((a, b) => (people[a] ?? "").localeCompare(people[b] ?? "") || a.localeCompare(b));
    }
    return value;
  };
  for (const card of cards) {
    const record = values.get(card.id) ?? {};
    const shown: CardField[] = [];
    for (const fieldId of cardFieldIds) {
      const field = byId.get(fieldId);
      if (!field || !active.has(`${card.typeId}:${fieldId}`)) continue;
      const value = inOrder(field.type, record[fieldId] ?? null);
      const text = cardText(field.type, value, { options, people });
      if (text === null) continue;
      shown.push({
        id: field.id,
        name: field.name,
        type: field.type,
        text,
        people: field.type === "person" || field.type === "people" ? asList(value).map((id) => people[id] ?? "") : [],
      });
    }
    if (shown.length > 0) result.set(card.id, shown);
  }
  return result;
}

/** Field and option names and people for custom field history rows (D10): current names, by ID. */
export async function historyNames(tx: Transaction, fieldIds: string[], valueIds: string[]) {
  const fields =
    fieldIds.length === 0
      ? []
      : await tx
          .select({ id: customFields.id, name: customFields.name, type: customFields.type })
          .from(customFields)
          .where(inArray(customFields.id, [...new Set(fieldIds)]));
  const options =
    valueIds.length === 0
      ? []
      : await tx
          .select({ id: customFieldOptions.id, name: customFieldOptions.name })
          .from(customFieldOptions)
          .where(inArray(customFieldOptions.id, [...new Set(valueIds)]));
  const people = await peopleNamed(tx, valueIds);
  return {
    fields: new Map(fields.map((field) => [field.id, field])),
    options: Object.fromEntries(options.map((option) => [option.id, option.name])) as Record<string, string>,
    people: Object.fromEntries(Object.entries(people).map(([id, person]) => [id, person.name])) as Record<string, string>,
  };
}
