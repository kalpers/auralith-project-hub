import { and, asc, count, eq, inArray, isNull, ne, sql } from "drizzle-orm";

import type { Database } from "@/db";
import {
  boardCardFields,
  customFieldOptions,
  customFields,
  organizations,
  projectItemTypeFields,
} from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import { updateVersioned } from "@/infrastructure/transactions/update-versioned";
import { withTransaction, type Transaction } from "@/infrastructure/transactions/with-transaction";
import { writeAuditEvent } from "@/modules/auditing/write-audit-event";
import { announceProjectChange } from "@/modules/live-updates/live-events";
import { requirePermission, type Actor } from "@/modules/permissions/authorize";

import {
  FIELD_TYPES,
  hasOptions,
  MAX_CARD_FIELDS,
  MAX_FIELDS,
  MAX_OPTIONS,
  normalizeFieldHelp,
  normalizeFieldName,
  normalizeOptionName,
  type FieldType,
} from "./field-rules";

/**
 * The organization's custom fields, for organization admins (7.1, 7.2, Phase 10 C2, D1 to D4,
 * D18): every field with its options and how many projects use it, a count only.
 */
export async function listFields(database: Database, actor: Actor | null) {
  return withTransaction(database, async (tx) => {
    const user = await requirePermission(tx, actor, "fields.manage");
    const fields = await tx
      .select({
        id: customFields.id,
        name: customFields.name,
        type: customFields.type,
        help: customFields.help,
        retired: sql<boolean>`${customFields.retiredAt} is not null`,
        version: customFields.version,
      })
      .from(customFields)
      .where(eq(customFields.organizationId, user.organizationId))
      .orderBy(asc(sql`lower(${customFields.name})`), asc(customFields.id));
    const ids = fields.map((field) => field.id);
    const options = ids.length === 0 ? [] : await optionsOf(tx, ids);
    const used = new Map(
      (ids.length === 0
        ? []
        : await tx
            .select({
              fieldId: projectItemTypeFields.fieldId,
              projects: sql<number>`count(distinct ${projectItemTypeFields.projectId})::int`,
            })
            .from(projectItemTypeFields)
            .where(inArray(projectItemTypeFields.fieldId, ids))
            .groupBy(projectItemTypeFields.fieldId)
      ).map((row) => [row.fieldId, row.projects]),
    );
    return fields.map((field) => ({
      ...field,
      options: options.filter((option) => option.fieldId === field.id).map(({ id, name, retired }) => ({ id, name, retired })),
      projects: used.get(field.id) ?? 0,
    }));
  });
}

/** Options of these fields, in order, retired ones included. */
export async function optionsOf(tx: Transaction, fieldIds: string[]) {
  if (fieldIds.length === 0) return [];
  return tx
    .select({
      id: customFieldOptions.id,
      fieldId: customFieldOptions.fieldId,
      name: customFieldOptions.name,
      retired: sql<boolean>`${customFieldOptions.retiredAt} is not null`,
    })
    .from(customFieldOptions)
    .where(inArray(customFieldOptions.fieldId, fieldIds))
    .orderBy(asc(customFieldOptions.position), asc(customFieldOptions.id));
}

async function assertNameFree(tx: Transaction, organizationId: string, name: string, exceptId?: string) {
  const [taken] = await tx
    .select({ id: customFields.id })
    .from(customFields)
    .where(
      and(
        eq(customFields.organizationId, organizationId),
        sql`lower(${customFields.name}) = lower(${name})`,
        exceptId ? ne(customFields.id, exceptId) : undefined,
      ),
    );
  if (taken) throw new AppError("conflict");
}

function fieldName(input: string): string {
  const name = normalizeFieldName(input);
  if (!name) throw new AppError("validation_failed");
  return name;
}

function fieldHelp(input: string): string {
  const help = normalizeFieldHelp(input);
  if (help === null) throw new AppError("validation_failed");
  return help;
}

/** Option names, trimmed and checked: none empty, none repeated without regard to case (D3). */
function optionNames(names: readonly string[]): string[] {
  const normalized = names.map((name) => normalizeOptionName(name));
  if (normalized.some((name) => name === null)) throw new AppError("validation_failed");
  const folded = new Set(normalized.map((name) => name!.toLowerCase()));
  if (folded.size !== normalized.length || normalized.length > MAX_OPTIONS) {
    throw new AppError("validation_failed");
  }
  return normalized as string[];
}

/** The projects that use a field on an item type or board card, to tell their open screens (D19). */
async function projectsUsing(tx: Transaction, fieldId: string): Promise<string[]> {
  const rows = await tx.execute<{ project_id: string }>(sql`
    select project_id from project_item_type_fields where field_id = ${fieldId}
    union
    select b.project_id from board_card_fields c join boards b on b.id = c.board_id where c.field_id = ${fieldId}`);
  return rows.map((row) => row.project_id);
}

async function announceFieldChange(tx: Transaction, fieldId: string): Promise<void> {
  for (const projectId of await projectsUsing(tx, fieldId)) {
    await announceProjectChange(tx, { projectId, change: "fields" });
  }
}

/**
 * A new field (7.2, D2). Choice fields may start with options. At most 200 per organization,
 * retired ones counted (D5); the organization row is locked so two at once can't pass the cap.
 */
export async function createField(
  database: Database,
  actor: Actor | null,
  input: { name: string; type: FieldType; help: string; options?: string[] },
): Promise<{ fieldId: string }> {
  return withTransaction(database, async (tx) => {
    const user = await requirePermission(tx, actor, "fields.manage");
    if (!(FIELD_TYPES as readonly string[]).includes(input.type)) throw new AppError("validation_failed");
    const name = fieldName(input.name);
    const help = fieldHelp(input.help);
    const options = optionNames(input.options ?? []);
    if (options.length > 0 && !hasOptions(input.type)) throw new AppError("validation_failed");
    await tx
      .select({ id: organizations.id })
      .from(organizations)
      .where(eq(organizations.id, user.organizationId))
      .for("update");
    const [{ total }] = await tx
      .select({ total: count() })
      .from(customFields)
      .where(eq(customFields.organizationId, user.organizationId));
    if (total >= MAX_FIELDS) throw new AppError("validation_failed");
    await assertNameFree(tx, user.organizationId, name);
    const [created] = await tx
      .insert(customFields)
      .values({ organizationId: user.organizationId, name, type: input.type, help })
      .onConflictDoNothing()
      .returning({ id: customFields.id });
    if (!created) throw new AppError("conflict");
    if (options.length > 0) {
      await tx.insert(customFieldOptions).values(
        options.map((option, position) => ({
          organizationId: user.organizationId,
          fieldId: created.id,
          name: option,
          position,
        })),
      );
    }
    await writeAuditEvent(tx, {
      organizationId: user.organizationId,
      actor: { type: "user", userId: user.id },
      requestId: actor!.requestId,
      event: "fields.created",
      target: { type: "custom_field", id: created.id },
      details: { type: input.type },
    });
    return { fieldId: created.id };
  });
}

async function requireField(tx: Transaction, organizationId: string, fieldId: string, lock = false) {
  const query = tx
    .select()
    .from(customFields)
    .where(and(eq(customFields.id, fieldId), eq(customFields.organizationId, organizationId)))
    .$dynamic();
  const [field] = lock ? await query.for("update") : await query;
  if (!field) throw new AppError("not_found");
  return field;
}

/** Renames a field or changes its help text. Its type never changes (D2). */
export async function changeField(
  database: Database,
  actor: Actor | null,
  input: { fieldId: string; name: string; help: string; expectedVersion: number },
): Promise<void> {
  await withTransaction(database, async (tx) => {
    const user = await requirePermission(tx, actor, "fields.manage");
    const field = await requireField(tx, user.organizationId, input.fieldId);
    const name = fieldName(input.name);
    const help = fieldHelp(input.help);
    await assertNameFree(tx, user.organizationId, name, field.id);
    await updateVersioned(tx, customFields, { id: field.id, expectedVersion: input.expectedVersion }, { name, help });
    await writeAuditEvent(tx, {
      organizationId: user.organizationId,
      actor: { type: "user", userId: user.id },
      requestId: actor!.requestId,
      event: "fields.changed",
      target: { type: "custom_field", id: field.id },
      details: {},
    });
    await announceFieldChange(tx, field.id);
  });
}

export type OptionInput = { id: string | null; name: string; retired: boolean };

/**
 * Saves a choice field's options, in order (D3): every existing option is listed, renamed, moved,
 * retired or restored; new ones have no ID. Options are never deleted, so items keep their values.
 */
export async function saveFieldOptions(
  database: Database,
  actor: Actor | null,
  input: { fieldId: string; expectedVersion: number; options: OptionInput[] },
): Promise<void> {
  await withTransaction(database, async (tx) => {
    const user = await requirePermission(tx, actor, "fields.manage");
    const field = await requireField(tx, user.organizationId, input.fieldId, true);
    if (!hasOptions(field.type)) throw new AppError("validation_failed");
    if (field.version !== input.expectedVersion) throw new AppError("conflict");
    const names = optionNames(input.options.map((option) => option.name));
    const existing = await optionsOf(tx, [field.id]);
    const byId = new Map(existing.map((option) => [option.id, option]));
    const listed = input.options.flatMap((option) => (option.id ? [option.id] : []));
    // Every existing option once, and no option of another field.
    if (new Set(listed).size !== listed.length || listed.length !== existing.length) {
      throw new AppError("validation_failed");
    }
    if (!listed.every((id) => byId.has(id))) throw new AppError("validation_failed");

    // Names are unique per field, so a swap of two names goes through names no option has first.
    if (existing.length > 0) {
      await tx
        .update(customFieldOptions)
        .set({ name: sql`${customFieldOptions.id}::text` })
        .where(eq(customFieldOptions.fieldId, field.id));
    }
    const added: string[] = [];
    const renamed: string[] = [];
    const retired: string[] = [];
    const restored: string[] = [];
    let reordered = false;
    for (const [position, option] of input.options.entries()) {
      const name = names[position];
      if (option.id) {
        const before = byId.get(option.id)!;
        if (before.name !== name) renamed.push(option.id);
        if (!before.retired && option.retired) retired.push(option.id);
        if (before.retired && !option.retired) restored.push(option.id);
        if (existing.indexOf(before) !== position) reordered = true;
        await tx
          .update(customFieldOptions)
          .set({
            name,
            position,
            retiredAt: option.retired ? sql`coalesce(${customFieldOptions.retiredAt}, now())` : null,
          })
          .where(eq(customFieldOptions.id, option.id));
      } else {
        const [row] = await tx
          .insert(customFieldOptions)
          .values({
            organizationId: user.organizationId,
            fieldId: field.id,
            name,
            position,
            retiredAt: option.retired ? sql`now()` : null,
          })
          .returning({ id: customFieldOptions.id });
        added.push(row.id);
      }
    }
    await tx
      .update(customFields)
      .set({ version: sql`${customFields.version} + 1` })
      .where(eq(customFields.id, field.id));
    await writeAuditEvent(tx, {
      organizationId: user.organizationId,
      actor: { type: "user", userId: user.id },
      requestId: actor!.requestId,
      event: "fields.options-changed",
      target: { type: "custom_field", id: field.id },
      details: { added, renamed, retired, restored, reordered },
    });
    await announceFieldChange(tx, field.id);
  });
}

/**
 * Retires a field, or restores it (D4). A retired field leaves every project, screen, card and
 * requirement, keeping its values, history and places; restoring brings it back to the same places.
 */
export async function setFieldRetired(
  database: Database,
  actor: Actor | null,
  input: { fieldId: string; retired: boolean; expectedVersion: number },
): Promise<void> {
  await withTransaction(database, async (tx) => {
    const user = await requirePermission(tx, actor, "fields.manage");
    const field = await requireField(tx, user.organizationId, input.fieldId);
    if ((field.retiredAt !== null) === input.retired) {
      // Already so: nothing to change, but a stale screen still hears about it.
      if (field.version !== input.expectedVersion) throw new AppError("conflict");
      return;
    }
    await updateVersioned(
      tx,
      customFields,
      { id: field.id, expectedVersion: input.expectedVersion },
      { retiredAt: input.retired ? sql`now()` : null },
    );
    await writeAuditEvent(tx, {
      organizationId: user.organizationId,
      actor: { type: "user", userId: user.id },
      requestId: actor!.requestId,
      event: input.retired ? "fields.retired" : "fields.restored",
      target: { type: "custom_field", id: field.id },
      details: {},
    });
    await announceFieldChange(tx, field.id);
  });
}

/** The organization's active fields, for project admins choosing (D13): no projects, no values. */
export async function activeOrganizationFields(tx: Transaction, organizationId: string) {
  return tx
    .select({ id: customFields.id, name: customFields.name, type: customFields.type, help: customFields.help })
    .from(customFields)
    .where(and(eq(customFields.organizationId, organizationId), isNull(customFields.retiredAt)))
    .orderBy(asc(sql`lower(${customFields.name})`), asc(customFields.id));
}

/**
 * A board's card fields that are active, in order, at most three (D16). A restored field takes its
 * old place back, which can push a later one off the cards until an administrator chooses again.
 */
export async function boardCardFieldIds(tx: Transaction, boardId: string): Promise<string[]> {
  const rows = await tx
    .select({ id: boardCardFields.fieldId })
    .from(boardCardFields)
    .innerJoin(customFields, eq(customFields.id, boardCardFields.fieldId))
    .where(and(eq(boardCardFields.boardId, boardId), isNull(customFields.retiredAt)))
    .orderBy(asc(boardCardFields.position), asc(boardCardFields.fieldId))
    .limit(MAX_CARD_FIELDS);
  return rows.map((row) => row.id);
}
