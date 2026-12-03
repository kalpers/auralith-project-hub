import { and, asc, eq, inArray, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import type { Database } from "@/db";
import {
  groups,
  itemAccessRequests,
  itemTypes,
  projectRoleGrants,
  users,
  workItemRestrictionMembers,
  workItemRestrictions,
  workItems,
} from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import { withTransaction, type Transaction } from "@/infrastructure/transactions/with-transaction";
import { writeAuditEvent } from "@/modules/auditing/write-audit-event";
import { createNotice } from "@/modules/auth/account-events";
import type { Actor } from "@/modules/permissions/authorize";
import { getItemPermissions, requireItemPermission } from "@/modules/permissions/item-access";
import { holdsOnProject, inGroup, requireProjectPermission } from "@/modules/permissions/project-access";
import { announceItemChange } from "@/modules/live-updates/live-events";

import { writeHistory } from "./history";
import { formatItemKey, MAX_RESTRICTION_MEMBERS } from "./item-rules";
import { announceLinkedItems } from "./links";

export type RestrictionMembers = { userIds: string[]; groupIds: string[] };

type ItemLike = { id: string; organizationId: string; projectId: string };
type ProjectLike = { id: string; organizationId: string; sbuId: string };

/**
 * Groups a person may put in a restriction: those holding a role on the project, and those they
 * belong to (D23).
 */
function offeredGroups(project: ProjectLike, userId: string) {
  return and(
    eq(groups.organizationId, project.organizationId),
    or(
      sql`exists (select 1 from ${projectRoleGrants} g where g.project_id = ${project.id} and g.group_id = ${groups.id})`,
      inGroup(sql`${groups.id}`, sql`${userId}::uuid`),
    ),
  );
}

/**
 * Checks a restriction's members: active people who can browse the project, and offered groups
 * (D23). Never beyond the project: anyone else would gain nothing, so they are refused instead.
 */
export async function checkRestrictionMembers(
  tx: Transaction,
  project: ProjectLike,
  setterUserId: string,
  input: RestrictionMembers,
): Promise<RestrictionMembers> {
  const userIds = [...new Set(input.userIds)].sort();
  const groupIds = [...new Set(input.groupIds)].sort();
  const total = userIds.length + groupIds.length;
  if (total === 0 || total > MAX_RESTRICTION_MEMBERS) throw new AppError("validation_failed");
  if (userIds.length > 0) {
    const people = await tx
      .select({ id: users.id })
      .from(users)
      .where(
        and(
          inArray(users.id, userIds),
          eq(users.status, "active"),
          eq(users.organizationId, project.organizationId),
          holdsOnProject(sql`${users.id}`, project.id, "project.browse"),
        ),
      );
    if (people.length !== userIds.length) throw new AppError("validation_failed");
  }
  if (groupIds.length > 0) {
    const found = await tx
      .select({ id: groups.id })
      .from(groups)
      .where(and(inArray(groups.id, groupIds), offeredGroups(project, setterUserId)))
      .for("share");
    if (found.length !== groupIds.length) throw new AppError("validation_failed");
  }
  return { userIds, groupIds };
}

/**
 * Replaces an item's restriction, or removes it with null. The person setting it must still be able
 * to edit the item afterwards, so nobody locks themselves out (12.5). Returns whether there was one.
 */
export async function writeRestriction(
  tx: Transaction,
  item: ItemLike,
  setterUserId: string,
  members: RestrictionMembers | null,
): Promise<RestrictionMembers | null> {
  const removed = await tx
    .delete(workItemRestrictionMembers)
    .where(eq(workItemRestrictionMembers.itemId, item.id))
    .returning({
      userId: workItemRestrictionMembers.userId,
      groupId: workItemRestrictionMembers.groupId,
    });
  const [had] = await tx
    .delete(workItemRestrictions)
    .where(eq(workItemRestrictions.itemId, item.id))
    .returning({ itemId: workItemRestrictions.itemId });
  if (members) {
    await tx
      .insert(workItemRestrictions)
      .values({ itemId: item.id, organizationId: item.organizationId, setByUserId: setterUserId });
    await tx.insert(workItemRestrictionMembers).values([
      ...members.userIds.map((userId) => ({
        organizationId: item.organizationId,
        itemId: item.id,
        userId,
      })),
      ...members.groupIds.map((groupId) => ({
        organizationId: item.organizationId,
        itemId: item.id,
        groupId,
      })),
    ]);
    if (!(await getItemPermissions(tx, setterUserId, item.id)).has("items.edit")) {
      throw new AppError("validation_failed");
    }
  }
  if (!had) return null;
  return {
    userIds: removed.flatMap((row) => (row.userId ? [row.userId] : [])),
    groupIds: removed.flatMap((row) => (row.groupId ? [row.groupId] : [])),
  };
}

/** Closes open requests from people the item now lets in. */
export async function closeAnsweredRequests(
  tx: Transaction,
  itemId: string,
  userId: string,
): Promise<void> {
  await tx
    .update(itemAccessRequests)
    .set({ state: "granted", resolvedByUserId: userId, resolvedAt: sql`now()` })
    .where(
      and(
        eq(itemAccessRequests.itemId, itemId),
        eq(itemAccessRequests.state, "open"),
        sql`exists (select 1 from work_item_restriction_members m where m.item_id = ${itemId} and (
          m.user_id = ${itemAccessRequests.requesterUserId}
          or (m.group_id is not null and ${inGroup(sql`m.group_id`, sql`${itemAccessRequests.requesterUserId}`)})
        ))`,
      ),
    );
}

function about(actor: Actor, project: ProjectLike, itemId: string) {
  return {
    organizationId: project.organizationId,
    actor: { type: "user" as const, userId: actor.userId },
    target: { type: "work_item", id: itemId },
    sbuId: project.sbuId,
    requestId: actor.requestId,
  };
}

/** Who is in an item's restriction, and who else could be, for people who can edit it (D23). */
export async function getItemRestriction(database: Database, actor: Actor | null, itemId: string) {
  return withTransaction(database, async (tx) => {
    const { user, item, project, level } = await requireItemPermission(
      tx,
      actor,
      { id: itemId },
      "items.edit",
    );
    // A subtask follows its parent (D21).
    const ownerId = level === "subtask" ? item.parentId! : item.id;
    const [restriction] = await tx
      .select({ setAt: workItemRestrictions.setAt, setByName: users.name })
      .from(workItemRestrictions)
      .innerJoin(users, eq(users.id, workItemRestrictions.setByUserId))
      .where(eq(workItemRestrictions.itemId, ownerId));
    const people = await tx
      .select({ id: users.id, name: users.name })
      .from(workItemRestrictionMembers)
      .innerJoin(users, eq(users.id, workItemRestrictionMembers.userId))
      .where(eq(workItemRestrictionMembers.itemId, ownerId))
      .orderBy(asc(sql`lower(${users.name})`));
    const memberGroups = await tx
      .select({ id: groups.id, name: groups.name })
      .from(workItemRestrictionMembers)
      .innerJoin(groups, eq(groups.id, workItemRestrictionMembers.groupId))
      .where(eq(workItemRestrictionMembers.itemId, ownerId))
      .orderBy(asc(sql`lower(${groups.name})`));
    const available = await tx
      .select({ id: groups.id, name: groups.name })
      .from(groups)
      .where(offeredGroups(project, user.id))
      .orderBy(asc(sql`lower(${groups.name})`));
    return {
      inherited: level === "subtask",
      restricted: Boolean(restriction),
      setAt: restriction?.setAt ?? null,
      setByName: restriction?.setByName ?? null,
      people,
      groups: memberGroups,
      availableGroups: available,
    };
  });
}

/**
 * Sets, changes or (with null) removes an item's restriction, for anyone who can edit it (12.5, D23).
 * Subtasks have none of their own.
 */
export async function setItemRestriction(
  database: Database,
  actor: Actor | null,
  input: { itemId: string; members: RestrictionMembers | null },
): Promise<void> {
  await withTransaction(database, async (tx) => {
    const { user, item, project, level } = await requireItemPermission(
      tx,
      actor,
      { id: input.itemId },
      "items.edit",
      { lock: true },
    );
    if (level === "subtask") throw new AppError("validation_failed");
    const members = input.members
      ? await checkRestrictionMembers(tx, project, user.id, input.members)
      : null;
    const before = await writeRestriction(tx, item, user.id, members);
    if (!before && !members) return;
    if (members) await closeAnsweredRequests(tx, item.id, user.id);
    await writeHistory(tx, item, user.id, [
      { field: "restriction", from: before !== null, to: members !== null },
    ]);
    const where = about(actor!, project, item.id);
    if (!members) {
      await writeAuditEvent(tx, { ...where, event: "items.restriction-removed", details: {} });
    } else {
      const event = before ? "items.restriction-changed" : "items.restricted";
      await writeAuditEvent(tx, { ...where, event, details: members });
    }
    await announceItemChange(tx, {
      projectId: project.id,
      itemId: item.id,
      parentId: item.parentId,
      change: "restricted",
    });
    await announceLinkedItems(tx, item.id);
  });
}

const setBy = alias(users, "set_by");
const reporter = alias(users, "reporter");

/**
 * Restricted items in a project, for its administrators, who may not be able to open them: key,
 * type, reporter and since when, never the summary (12.6, D24).
 */
export async function listRestrictedItems(database: Database, actor: Actor | null, projectId: string) {
  return withTransaction(database, async (tx) => {
    const { project } = await requireProjectPermission(
      tx,
      actor,
      { id: projectId },
      "project.administer",
    );
    const rows = await tx
      .select({
        itemId: workItems.id,
        number: workItems.number,
        typeName: itemTypes.name,
        typeIcon: itemTypes.icon,
        reporterName: reporter.name,
        setAt: workItemRestrictions.setAt,
        setByName: setBy.name,
      })
      .from(workItemRestrictions)
      .innerJoin(workItems, eq(workItems.id, workItemRestrictions.itemId))
      .innerJoin(itemTypes, eq(itemTypes.id, workItems.itemTypeId))
      .innerJoin(reporter, eq(reporter.id, workItems.reporterUserId))
      .innerJoin(setBy, eq(setBy.id, workItemRestrictions.setByUserId))
      .where(eq(workItems.projectId, project.id))
      .orderBy(asc(workItems.number));
    return rows.map((row) => ({ ...row, key: formatItemKey(project.key, row.number) }));
  });
}

/**
 * A project administrator removes a restriction without opening the item. Audited, and the reporter
 * is told (12.6, C5).
 */
export async function removeRestrictionAsAdmin(
  database: Database,
  actor: Actor | null,
  input: { projectId: string; itemId: string; emailEnabled: boolean },
): Promise<void> {
  await withTransaction(database, async (tx) => {
    const { user, project } = await requireProjectPermission(
      tx,
      actor,
      { id: input.projectId },
      "project.administer",
      { lock: true },
    );
    const [item] = await tx
      .select()
      .from(workItems)
      .where(and(eq(workItems.id, input.itemId), eq(workItems.projectId, project.id)))
      .for("no key update");
    if (!item) throw new AppError("not_found");
    const before = await writeRestriction(tx, item, user.id, null);
    if (!before) throw new AppError("not_found");
    await writeHistory(tx, item, user.id, [{ field: "restriction", from: true, to: false }]);
    await writeAuditEvent(tx, {
      ...about(actor!, project, item.id),
      event: "items.restriction-removed-by-admin",
      details: { reporterUserId: item.reporterUserId },
    });
    const [person] = await tx
      .select({ id: users.id, organizationId: users.organizationId, status: users.status })
      .from(users)
      .where(eq(users.id, item.reporterUserId));
    if (person.status === "active" && person.id !== user.id) {
      await createNotice(tx, person, "item_restriction_removed", input.emailEnabled);
    }
    await announceItemChange(tx, {
      projectId: project.id,
      itemId: item.id,
      parentId: item.parentId,
      change: "restricted",
    });
    await announceLinkedItems(tx, item.id);
  });
}

