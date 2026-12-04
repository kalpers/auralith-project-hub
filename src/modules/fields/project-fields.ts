import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";

import type { Database } from "@/db";
import {
  boardCardFields,
  boards,
  customFields,
  itemTypes,
  projectItemTypeFields,
  projectItemTypes,
} from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import { withTransaction, type Transaction } from "@/infrastructure/transactions/with-transaction";
import { writeAuditEvent } from "@/modules/auditing/write-audit-event";
import { announceProjectChange } from "@/modules/live-updates/live-events";
import type { Actor } from "@/modules/permissions/authorize";
import { requireProjectPermission } from "@/modules/permissions/project-access";
import { typeOrder } from "@/modules/work-items/item-types";

import { activeOrganizationFields, boardCardFieldIds } from "./fields";
import { checkTypeSetup, MAX_CARD_FIELDS, type TypeFieldSetup } from "./field-rules";

/** A type's active setup, in order: what the Fields tab shows and compares a save against (D12). */
async function typeSetup(tx: Transaction, projectId: string, itemTypeId: string): Promise<TypeFieldSetup> {
  return tx
    .select({ fieldId: projectItemTypeFields.fieldId, required: projectItemTypeFields.required })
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

/**
 * A project's custom field setup, for people who administer it (7.2, 7.3, D12, D13): the types it
 * uses, each with its fields in order and which are required, and the organization's active fields
 * to choose from (names, types and help text; not which projects use them).
 */
export async function getProjectFieldSetup(database: Database, actor: Actor | null, projectId: string) {
  return withTransaction(database, async (tx) => {
    const { project } = await requireProjectPermission(tx, actor, { id: projectId }, "project.administer");
    const types = await tx
      .select({ id: itemTypes.id, name: itemTypes.name, icon: itemTypes.icon, level: itemTypes.level })
      .from(projectItemTypes)
      .innerJoin(itemTypes, eq(itemTypes.id, projectItemTypes.itemTypeId))
      .where(eq(projectItemTypes.projectId, project.id))
      .orderBy(asc(itemTypes.level), ...typeOrder);
    const setups: Record<string, TypeFieldSetup> = {};
    for (const type of types) setups[type.id] = await typeSetup(tx, project.id, type.id);
    return {
      project: { id: project.id, key: project.key },
      types: types.map((type) => ({ ...type, fields: setups[type.id] })),
      fields: await activeOrganizationFields(tx, project.organizationId),
    };
  });
}

/**
 * Sets the fields one item type uses in a project, in order, and which are required (7.2, 7.3, D12).
 * The setup this screen last showed must still be current, else nothing is saved (a conflict).
 * Retired fields keep their places, so restoring one puts it back (D4). Values stay in any case
 * (7.5). Audited with IDs; open item screens and boards refresh (D19, D20).
 */
export async function setProjectTypeFields(
  database: Database,
  actor: Actor | null,
  input: { projectId: string; itemTypeId: string; shown: TypeFieldSetup; fields: TypeFieldSetup },
): Promise<void> {
  await withTransaction(database, async (tx) => {
    const { project } = await requireProjectPermission(tx, actor, { id: input.projectId }, "project.administer", {
      lock: true,
    });
    const [type] = await tx
      .select({ id: projectItemTypes.itemTypeId })
      .from(projectItemTypes)
      .where(and(eq(projectItemTypes.projectId, project.id), eq(projectItemTypes.itemTypeId, input.itemTypeId)));
    if (!type) throw new AppError("validation_failed");
    const before = await typeSetup(tx, project.id, type.id);
    if (JSON.stringify(before) !== JSON.stringify(input.shown)) throw new AppError("conflict");

    const ids = input.fields.map((entry) => entry.fieldId);
    const known =
      ids.length === 0
        ? []
        : await tx
            .select({ id: customFields.id, type: customFields.type, retiredAt: customFields.retiredAt })
            .from(customFields)
            .where(and(eq(customFields.organizationId, project.organizationId), inArray(customFields.id, ids)));
    const problem = checkTypeSetup(
      input.fields,
      new Map(known.map((field) => [field.id, { type: field.type, retired: field.retiredAt !== null }])),
    );
    if (problem) throw new AppError("validation_failed");

    // Active fields are replaced; retired ones stay where they were.
    const active = before.map((entry) => entry.fieldId);
    if (active.length > 0) {
      await tx
        .delete(projectItemTypeFields)
        .where(
          and(
            eq(projectItemTypeFields.projectId, project.id),
            eq(projectItemTypeFields.itemTypeId, type.id),
            inArray(projectItemTypeFields.fieldId, active),
          ),
        );
    }
    if (input.fields.length > 0) {
      // Positions retired fields hold are skipped, so restoring one puts it back where it was.
      const held = new Set(
        (
          await tx
            .select({ position: projectItemTypeFields.position })
            .from(projectItemTypeFields)
            .where(and(eq(projectItemTypeFields.projectId, project.id), eq(projectItemTypeFields.itemTypeId, type.id)))
        ).map((row) => row.position),
      );
      let position = 0;
      const next = () => {
        while (held.has(position)) position += 1;
        return position++;
      };
      await tx.insert(projectItemTypeFields).values(
        input.fields.map((entry) => ({
          projectId: project.id,
          itemTypeId: type.id,
          fieldId: entry.fieldId,
          position: next(),
          required: entry.required,
        })),
      );
    }
    const had = new Set(active);
    const has = new Set(ids);
    const wasRequired = new Set(before.filter((entry) => entry.required).map((entry) => entry.fieldId));
    const kept = before.filter((entry) => has.has(entry.fieldId)).map((entry) => entry.fieldId);
    await writeAuditEvent(tx, {
      organizationId: project.organizationId,
      actor: { type: "user", userId: actor!.userId },
      requestId: actor!.requestId,
      sbuId: project.sbuId,
      event: "projects.fields-changed",
      target: { type: "project", id: project.id },
      details: {
        itemTypeId: type.id,
        added: ids.filter((id) => !had.has(id)),
        removed: active.filter((id) => !has.has(id)),
        required: input.fields
          .filter((entry) => entry.required && !wasRequired.has(entry.fieldId))
          .map((entry) => entry.fieldId),
        reordered: JSON.stringify(kept) !== JSON.stringify(ids.filter((id) => had.has(id))),
      },
    });
    await announceProjectChange(tx, { projectId: project.id, change: "fields" });
  });
}

/**
 * A board's card fields and the fields that may be chosen, for people who administer the project
 * (7.4, C1, D16): fields the project uses on at least one item type.
 */
export async function getBoardCardFields(database: Database, actor: Actor | null, projectId: string) {
  return withTransaction(database, async (tx) => {
    const { project } = await requireProjectPermission(tx, actor, { id: projectId }, "project.administer");
    const [board] = await tx.select({ id: boards.id }).from(boards).where(eq(boards.projectId, project.id));
    if (!board) throw new AppError("not_found");
    return { chosen: await boardCardFieldIds(tx, board.id), choices: await projectFieldChoices(tx, project.id) };
  });
}

/** Active fields a project uses on any of its item types, by name. */
async function projectFieldChoices(tx: Transaction, projectId: string) {
  return tx
    .selectDistinct({ id: customFields.id, name: customFields.name, type: customFields.type, lower: sql`lower(${customFields.name})` })
    .from(projectItemTypeFields)
    .innerJoin(customFields, eq(customFields.id, projectItemTypeFields.fieldId))
    .where(and(eq(projectItemTypeFields.projectId, projectId), isNull(customFields.retiredAt)))
    .orderBy(sql`lower(${customFields.name})`, asc(customFields.id))
    .then((rows) => rows.map(({ id, name, type }) => ({ id, name, type })));
}

/**
 * Chooses up to three custom fields for a board's cards, in order (7.4, C1, D16). The list this
 * screen last showed must still be current. Audited with IDs; open boards refresh.
 */
export async function setBoardCardFields(
  database: Database,
  actor: Actor | null,
  input: { projectId: string; shown: string[]; fieldIds: string[] },
): Promise<void> {
  await withTransaction(database, async (tx) => {
    const { project } = await requireProjectPermission(tx, actor, { id: input.projectId }, "project.administer");
    const [board] = await tx.select({ id: boards.id }).from(boards).where(eq(boards.projectId, project.id)).for("update");
    if (!board) throw new AppError("not_found");
    const before = await boardCardFieldIds(tx, board.id);
    if (JSON.stringify(before) !== JSON.stringify(input.shown)) throw new AppError("conflict");
    const ids = input.fieldIds;
    if (ids.length > MAX_CARD_FIELDS || new Set(ids).size !== ids.length) throw new AppError("validation_failed");
    const choices = new Set((await projectFieldChoices(tx, project.id)).map((field) => field.id));
    if (!ids.every((id) => choices.has(id))) throw new AppError("validation_failed");
    // Retired fields keep their places, so restoring one puts it back (D4); cards show the first three.
    if (before.length > 0) {
      await tx
        .delete(boardCardFields)
        .where(and(eq(boardCardFields.boardId, board.id), inArray(boardCardFields.fieldId, before)));
    }
    if (ids.length > 0) {
      await tx
        .insert(boardCardFields)
        .values(ids.map((fieldId, position) => ({ boardId: board.id, fieldId, position })))
        .onConflictDoUpdate({
          target: [boardCardFields.boardId, boardCardFields.fieldId],
          set: { position: sql`excluded.position` },
        });
    }
    await writeAuditEvent(tx, {
      organizationId: project.organizationId,
      actor: { type: "user", userId: actor!.userId },
      requestId: actor!.requestId,
      sbuId: project.sbuId,
      event: "boards.card-fields-changed",
      target: { type: "project", id: project.id },
      details: { fieldIds: ids },
    });
    await announceProjectChange(tx, { projectId: project.id, change: "fields" });
  });
}
