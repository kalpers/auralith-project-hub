import { and, asc, desc, eq, inArray, isNotNull, isNull, lt, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import type { Database } from "@/db";
import { itemAttachments, itemTypes, projects, users, workItems } from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import { withTransaction, type Transaction } from "@/infrastructure/transactions/with-transaction";
import { writeAuditEvent, writeAuditEvents } from "@/modules/auditing/write-audit-event";
import { releaseObjects } from "@/modules/files/stored-objects";
import { announceItemChange } from "@/modules/live-updates/live-events";
import { requireUser, type Actor } from "@/modules/permissions/authorize";
import { itemAccess, requireItemPermission } from "@/modules/permissions/item-access";
import { requireProjectPermission } from "@/modules/permissions/project-access";
import type { ProjectPermission } from "@/modules/permissions/project-permissions";
import { PURGE_BATCH, SUBTASK_LIMIT, TRASH_DAYS, trashDaysLeft } from "@/modules/projects/lifecycle-rules";

import { writeHistory } from "./history";
import { formatItemKey } from "./item-rules";

/** An array of IDs as a PostgreSQL `uuid[]` value, for the purge functions (migration 0029). */
export function uuidArray(ids: readonly string[]): SQL {
  return sql`array[${sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  )}]::uuid[]`;
}

/**
 * Moves an item and its subtasks to the project's trash (2.10, Phase 18 D18). They vanish from every
 * read path at once, as missing ones do, and stay for 30 days. Needs "delete items" and the item's
 * key typed as confirmation.
 */
export async function deleteItem(
  database: Database,
  actor: Actor | null,
  input: { itemId: string; confirmKey: string },
): Promise<void> {
  await withTransaction(database, async (tx) => {
    const { user, item, project, level } = await requireItemPermission(
      tx,
      actor,
      { id: input.itemId },
      "items.delete",
      { lock: true },
    );
    if (input.confirmKey.trim().toUpperCase() !== formatItemKey(project.key, item.number)) {
      throw new AppError("validation_failed");
    }
    const subtasks =
      level === "subtask"
        ? []
        : await tx
            .select({ id: workItems.id, parentId: workItems.parentId, number: workItems.number })
            .from(workItems)
            .innerJoin(itemTypes, eq(itemTypes.id, workItems.itemTypeId))
            .where(and(eq(workItems.parentId, item.id), eq(itemTypes.level, "subtask"), isNull(workItems.deletedAt)))
            .orderBy(asc(workItems.number))
            .for("no key update", { of: workItems });
    if (subtasks.length > SUBTASK_LIMIT) throw new AppError("not_possible");
    const all = [item.id, ...subtasks.map((subtask) => subtask.id)];
    await tx
      .update(workItems)
      .set({
        deletedAt: sql`now()`,
        deletedByUserId: user.id,
        version: sql`${workItems.version} + 1`,
        updatedAt: sql`now()`,
      })
      .where(inArray(workItems.id, all));
    for (const id of all) {
      await writeHistory(tx, { id, organizationId: item.organizationId, projectId: project.id }, user.id, [
        { field: "trashed", from: false, to: true },
      ], false);
    }
    await writeAuditEvent(tx, {
      organizationId: item.organizationId,
      actor: { type: "user", userId: user.id },
      target: { type: "work-item", id: item.id },
      sbuId: project.sbuId,
      requestId: actor!.requestId,
      event: "items.deleted",
      details: { subtasks: subtasks.length },
    });
    for (const id of all) {
      await announceItemChange(tx, {
        projectId: project.id,
        itemId: id,
        parentId: id === item.id ? item.parentId : item.id,
        change: "updated",
      });
    }
  });
}

/** Permissions a person holds on a trashed item: the same definition of access, asked for the trash. */
async function trashedPermissions(tx: Transaction, userId: string, itemId: string): Promise<Set<ProjectPermission>> {
  const rows = await tx.execute<{ permission: ProjectPermission }>(
    sql`select a.permission from ${itemAccess(userId, { itemId }, { trashed: true })} a`,
  );
  return new Set(rows.map((row) => row.permission));
}

/**
 * Puts a trashed item back with its subtasks, as it was (D19). Needs "delete items". A subtask comes
 * back only with its parent. Anything that isn't in the trash, hidden or missing is not found.
 */
export async function restoreItem(database: Database, actor: Actor | null, input: { itemId: string }): Promise<void> {
  await withTransaction(database, async (tx) => {
    const user = await requireUser(tx, actor);
    const [row] = await tx
      .select({ item: workItems, project: projects, level: itemTypes.level })
      .from(workItems)
      .innerJoin(projects, eq(projects.id, workItems.projectId))
      .innerJoin(itemTypes, eq(itemTypes.id, workItems.itemTypeId))
      .where(eq(workItems.id, input.itemId))
      .for("no key update", { of: workItems });
    if (!row || row.item.organizationId !== user.organizationId || !row.item.deletedAt) throw new AppError("not_found");
    const permissions = await trashedPermissions(tx, user.id, row.item.id);
    if (!permissions.has("project.browse")) throw new AppError("not_found");
    if (!permissions.has("items.delete")) throw new AppError("forbidden");
    if (row.project.archivedAt) throw new AppError("archived");
    if (row.level === "subtask" && row.item.parentId) {
      const [parent] = await tx
        .select({ deletedAt: workItems.deletedAt })
        .from(workItems)
        .where(eq(workItems.id, row.item.parentId));
      if (parent?.deletedAt) throw new AppError("not_possible");
    }
    const subtasks =
      row.level === "subtask"
        ? []
        : await tx
            .select({ id: workItems.id })
            .from(workItems)
            .innerJoin(itemTypes, eq(itemTypes.id, workItems.itemTypeId))
            .where(
              and(
                eq(workItems.parentId, row.item.id),
                eq(itemTypes.level, "subtask"),
                // Deleted with their parent, not on their own before it: the same instant, compared in
                // the database, which keeps more digits than a JavaScript date.
                sql`${workItems.deletedAt} = (select p.deleted_at from work_items p where p.id = ${row.item.id})`,
              ),
            );
    const all = [row.item.id, ...subtasks.map((subtask) => subtask.id)];
    await tx
      .update(workItems)
      .set({
        deletedAt: null,
        deletedByUserId: null,
        version: sql`${workItems.version} + 1`,
        updatedAt: sql`now()`,
      })
      .where(inArray(workItems.id, all));
    for (const id of all) {
      await writeHistory(tx, { id, organizationId: row.item.organizationId, projectId: row.project.id }, user.id, [
        { field: "trashed", from: true, to: false },
      ], false);
    }
    await writeAuditEvent(tx, {
      organizationId: row.item.organizationId,
      actor: { type: "user", userId: user.id },
      target: { type: "work-item", id: row.item.id },
      sbuId: row.project.sbuId,
      requestId: actor!.requestId,
      event: "items.restored",
      details: { subtasks: subtasks.length },
    });
    for (const id of all) {
      await announceItemChange(tx, {
        projectId: row.project.id,
        itemId: id,
        parentId: id === row.item.id ? row.item.parentId : row.item.id,
        change: "created",
      });
    }
  });
}

const deleter = alias(users, "deleter");

/**
 * A project's trash, for people who hold "delete items" there (D19). Anyone else, and anyone who
 * can't browse the project, gets not found. Restricted items show only to people allowed in.
 */
export async function listTrash(database: Database, actor: Actor | null, input: { projectKey: string }) {
  return withTransaction(database, async (tx) => {
    // Account problems (sign-in, two-step setup) keep their own answers; only a missing permission is "not found".
    await requireUser(tx, actor);
    let authorized;
    try {
      authorized = await requireProjectPermission(tx, actor, { key: input.projectKey }, "items.delete");
    } catch (error) {
      if (error instanceof AppError && error.code === "forbidden") throw new AppError("not_found");
      throw error;
    }
    const { user, project } = authorized;
    const parent = alias(workItems, "parent");
    const rows = await tx
      .select({
        id: workItems.id,
        number: workItems.number,
        summary: workItems.summary,
        typeName: itemTypes.name,
        typeIcon: itemTypes.icon,
        deletedAt: workItems.deletedAt,
        deletedByName: deleter.name,
      })
      .from(workItems)
      .innerJoin(itemTypes, eq(itemTypes.id, workItems.itemTypeId))
      .innerJoin(deleter, eq(deleter.id, workItems.deletedByUserId))
      .leftJoin(parent, eq(parent.id, workItems.parentId))
      .where(
        and(
          eq(workItems.projectId, project.id),
          isNotNull(workItems.deletedAt),
          sql`${workItems.id} in (select a.item_id from ${itemAccess(user.id, { projectId: project.id }, { trashed: true })} a where a.permission = 'items.delete')`,
          // A subtask deleted with its parent is restored with it.
          sql`(${itemTypes.level} <> 'subtask' or ${parent.deletedAt} is null)`,
        ),
      )
      .orderBy(desc(workItems.deletedAt), asc(workItems.number))
      .limit(500);
    const now = new Date();
    return {
      project: { id: project.id, key: project.key, name: project.name, color: project.color, template: project.template },
      days: TRASH_DAYS,
      rows: rows.map((row) => ({
        id: row.id,
        key: formatItemKey(project.key, row.number),
        summary: row.summary,
        typeName: row.typeName,
        typeIcon: row.typeIcon,
        deletedAt: row.deletedAt!,
        deletedByName: row.deletedByName,
        daysLeft: trashDaysLeft(row.deletedAt!, now),
      })),
    };
  });
}

/**
 * Removes items that have been in the trash for 30 days, with everything about them (2.10, D20), a
 * batch at a time. Run hourly by the worker. Stored files are let go of through the outbox after
 * commit. Each batch is audited as a count per project, never content. Returns how many it purged.
 */
export async function purgeExpiredTrash(database: Database, now: Date = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - TRASH_DAYS * 24 * 60 * 60 * 1000);
  let purged = 0;
  for (;;) {
    const count = await withTransaction(database, async (tx) => {
      const due = await tx
        .select({ id: workItems.id, projectId: workItems.projectId, organizationId: workItems.organizationId })
        .from(workItems)
        .where(and(isNotNull(workItems.deletedAt), lt(workItems.deletedAt, cutoff)))
        .orderBy(asc(workItems.deletedAt), asc(workItems.id))
        .limit(PURGE_BATCH)
        .for("update", { of: workItems, skipLocked: true });
      if (due.length === 0) return 0;
      const ids = due.map((row) => row.id);
      const objects = await tx
        .select({ id: itemAttachments.storedObjectId })
        .from(itemAttachments)
        .where(and(inArray(itemAttachments.itemId, ids), isNotNull(itemAttachments.storedObjectId)));
      await tx.execute(sql`select purge_trashed_items(${uuidArray(ids)})`);
      // Nothing uses these bytes now; their removal goes through the outbox after commit.
      await releaseObjects(
        tx,
        objects.flatMap((object) => (object.id ? [object.id] : [])),
      );
      const perProject = new Map<string, { organizationId: string; items: number }>();
      for (const row of due) {
        const held = perProject.get(row.projectId) ?? { organizationId: row.organizationId, items: 0 };
        held.items += 1;
        perProject.set(row.projectId, held);
      }
      for (const [projectId, held] of perProject) {
        await writeAuditEvents(tx, {
          organizationId: held.organizationId,
          event: "items.purged",
          actor: { type: "system" },
          targets: [{ type: "project", id: projectId, details: { projectId, items: held.items } }],
        });
      }
      return due.length;
    });
    purged += count;
    if (count < PURGE_BATCH) return purged;
  }
}
