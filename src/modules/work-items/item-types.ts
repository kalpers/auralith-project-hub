import { and, asc, count, eq, inArray, ne, sql } from "drizzle-orm";

import type { Database } from "@/db";
import { itemTypes, projectItemTypes, projects, workItems } from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import { updateVersioned } from "@/infrastructure/transactions/update-versioned";
import { withTransaction, type Transaction } from "@/infrastructure/transactions/with-transaction";
import { writeAuditEvent } from "@/modules/auditing/write-audit-event";
import { requirePermission, type Actor } from "@/modules/permissions/authorize";
import { requireProjectPermission } from "@/modules/permissions/project-access";
import type { ProjectTemplate } from "@/modules/permissions/project-permissions";

import { BUILT_IN_KEYS, TEMPLATE_TYPES, type ItemIcon, type ItemLevel } from "./item-rules";

/** Built-in types in their usual order, then added ones by age. */
export const typeOrder = [
  sql`array_position(array[${sql.join(
    BUILT_IN_KEYS.map((key) => sql`${key}`),
    sql`, `,
  )}]::text[], ${itemTypes.builtIn}) nulls last`,
  asc(itemTypes.createdAt),
  asc(itemTypes.id),
];

const typeColumns = {
  id: itemTypes.id,
  name: itemTypes.name,
  icon: itemTypes.icon,
  level: itemTypes.level,
  builtIn: itemTypes.builtIn,
  version: itemTypes.version,
};

/** The organization's item types, for organization admins (2.1, D1). */
export async function listItemTypes(database: Database, actor: Actor | null) {
  return withTransaction(database, async (tx) => {
    const user = await requirePermission(tx, actor, "item-types.manage");
    return tx
      .select(typeColumns)
      .from(itemTypes)
      .where(eq(itemTypes.organizationId, user.organizationId))
      .orderBy(asc(itemTypes.level), ...typeOrder);
  });
}

async function assertNameFree(
  tx: Transaction,
  organizationId: string,
  name: string,
  exceptId?: string,
): Promise<void> {
  const [taken] = await tx
    .select({ id: itemTypes.id })
    .from(itemTypes)
    .where(
      and(
        eq(itemTypes.organizationId, organizationId),
        sql`lower(${itemTypes.name}) = lower(${name})`,
        exceptId ? ne(itemTypes.id, exceptId) : undefined,
      ),
    );
  if (taken) throw new AppError("conflict");
}

/** A new type, for projects to turn on (2.1). Two at once with one name: the index settles it. */
export async function createItemType(
  database: Database,
  actor: Actor | null,
  input: { name: string; icon: ItemIcon; level: ItemLevel },
): Promise<{ itemTypeId: string }> {
  return withTransaction(database, async (tx) => {
    const user = await requirePermission(tx, actor, "item-types.manage");
    await assertNameFree(tx, user.organizationId, input.name);
    const [created] = await tx
      .insert(itemTypes)
      .values({ organizationId: user.organizationId, ...input })
      .onConflictDoNothing()
      .returning({ id: itemTypes.id });
    if (!created) throw new AppError("conflict");
    await writeAuditEvent(tx, {
      organizationId: user.organizationId,
      actor: { type: "user", userId: user.id },
      requestId: actor!.requestId,
      event: "item-types.created",
      target: { type: "item_type", id: created.id },
      details: { level: input.level },
    });
    return { itemTypeId: created.id };
  });
}

/** Renames a type or changes its icon. Its level never changes (D9). */
export async function changeItemType(
  database: Database,
  actor: Actor | null,
  input: { itemTypeId: string; name: string; icon: ItemIcon; expectedVersion: number },
): Promise<void> {
  await withTransaction(database, async (tx) => {
    const user = await requirePermission(tx, actor, "item-types.manage");
    const [type] = await tx
      .select({ id: itemTypes.id })
      .from(itemTypes)
      .where(
        and(eq(itemTypes.id, input.itemTypeId), eq(itemTypes.organizationId, user.organizationId)),
      );
    if (!type) throw new AppError("not_found");
    await assertNameFree(tx, user.organizationId, input.name, type.id);
    await updateVersioned(
      tx,
      itemTypes,
      { id: type.id, expectedVersion: input.expectedVersion },
      { name: input.name, icon: input.icon },
    );
    await writeAuditEvent(tx, {
      organizationId: user.organizationId,
      actor: { type: "user", userId: user.id },
      requestId: actor!.requestId,
      event: "item-types.changed",
      target: { type: "item_type", id: type.id },
      details: {},
    });
  });
}

/** Turns on a new project's template types (1.3, D2). Called by the command creating it. */
export async function applyTemplateTypes(
  tx: Transaction,
  project: { id: string; organizationId: string; template: ProjectTemplate },
): Promise<void> {
  const types = await tx
    .select({ id: itemTypes.id })
    .from(itemTypes)
    .where(
      and(
        eq(itemTypes.organizationId, project.organizationId),
        inArray(itemTypes.builtIn, [...TEMPLATE_TYPES[project.template]]),
      ),
    );
  if (types.length === 0) return;
  await tx
    .insert(projectItemTypes)
    .values(types.map((type) => ({ projectId: project.id, itemTypeId: type.id })));
}

/** Every type, whether this project uses it, and how many of its items have it (D2). */
export async function getProjectItemTypes(
  database: Database,
  actor: Actor | null,
  projectId: string,
) {
  return withTransaction(database, async (tx) => {
    const { project } = await requireProjectPermission(
      tx,
      actor,
      { id: projectId },
      "project.administer",
    );
    const enabled = new Set(
      (
        await tx
          .select({ id: projectItemTypes.itemTypeId })
          .from(projectItemTypes)
          .where(eq(projectItemTypes.projectId, project.id))
      ).map((row) => row.id),
    );
    // A count only; restricted items are counted, which reveals nothing about them.
    const used = new Map(
      (
        await tx
          .select({ id: workItems.itemTypeId, items: count() })
          .from(workItems)
          .where(eq(workItems.projectId, project.id))
          .groupBy(workItems.itemTypeId)
      ).map((row) => [row.id, row.items]),
    );
    const types = await tx
      .select(typeColumns)
      .from(itemTypes)
      .where(eq(itemTypes.organizationId, project.organizationId))
      .orderBy(asc(itemTypes.level), ...typeOrder);
    return {
      version: project.version,
      types: types.map((type) => ({
        ...type,
        enabled: enabled.has(type.id),
        items: used.get(type.id) ?? 0,
      })),
    };
  });
}

/**
 * Chooses the types a project uses. Turning one off stops new items of it and leaves existing ones.
 * At least one standard type stays on (D2).
 */
export async function setProjectItemTypes(
  database: Database,
  actor: Actor | null,
  input: { projectId: string; itemTypeIds: string[]; expectedVersion: number },
): Promise<void> {
  await withTransaction(database, async (tx) => {
    const { project } = await requireProjectPermission(
      tx,
      actor,
      { id: input.projectId },
      "project.administer",
      { lock: true },
    );
    const wanted = [...new Set(input.itemTypeIds)];
    const chosen =
      wanted.length === 0
        ? []
        : await tx
            .select({ id: itemTypes.id, level: itemTypes.level })
            .from(itemTypes)
            .where(
              and(
                eq(itemTypes.organizationId, project.organizationId),
                inArray(itemTypes.id, wanted),
              ),
            );
    if (chosen.length !== wanted.length) throw new AppError("validation_failed");
    if (!chosen.some((type) => type.level === "standard")) throw new AppError("validation_failed");

    const before = await tx
      .delete(projectItemTypes)
      .where(eq(projectItemTypes.projectId, project.id))
      .returning({ id: projectItemTypes.itemTypeId });
    await tx
      .insert(projectItemTypes)
      .values(wanted.map((itemTypeId) => ({ projectId: project.id, itemTypeId })));
    await updateVersioned(
      tx,
      projects,
      { id: project.id, expectedVersion: input.expectedVersion },
      {},
    );
    const had = new Set(before.map((row) => row.id));
    await writeAuditEvent(tx, {
      organizationId: project.organizationId,
      actor: { type: "user", userId: actor!.userId },
      requestId: actor!.requestId,
      sbuId: project.sbuId,
      event: "projects.item-types-changed",
      target: { type: "project", id: project.id },
      details: {
        added: wanted.filter((id) => !had.has(id)).sort(),
        removed: [...had].filter((id) => !wanted.includes(id)).sort(),
      },
    });
  });
}
