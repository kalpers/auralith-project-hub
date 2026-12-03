import { and, asc, count, eq, ne, sql } from "drizzle-orm";

import type { Database } from "@/db";
import {
  itemAccessRequests,
  projects,
  users,
  workItemRestrictionMembers,
  workItemRestrictions,
  workItems,
} from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import { withTransaction, type Transaction } from "@/infrastructure/transactions/with-transaction";
import { writeAuditEvent } from "@/modules/auditing/write-audit-event";
import { createNotice } from "@/modules/auth/account-events";
import { requireUser, type Actor } from "@/modules/permissions/authorize";
import {
  getItemPermissions,
  holdsOnItem,
  requireItemPermission,
} from "@/modules/permissions/item-access";
import {
  getProjectPermissions,
  holdsOnProject,
  requireProjectPermission,
} from "@/modules/permissions/project-access";
import { announceItemChange } from "@/modules/live-updates/live-events";

import { writeHistory } from "./history";
import { formatItemKey, MAX_NOTE, parseItemKey } from "./item-rules";

const MAX_OPEN_REQUESTS = 20;

function about(actor: Actor, project: { organizationId: string; sbuId: string }, itemId: string) {
  return {
    organizationId: project.organizationId,
    actor: { type: "user" as const, userId: actor.userId },
    target: { type: "work_item", id: itemId },
    sbuId: project.sbuId,
    requestId: actor.requestId,
  };
}

/**
 * Asks for access to the item at an address (12.7, D25). The result is the same whether or not the
 * item exists, the person can already see it, a request is open or the limit is reached. A request
 * goes to the project's administrators, and for a restricted item to whoever set it (C6).
 */
export async function requestItemAccess(
  database: Database,
  actor: Actor | null,
  input: { key: string; note: string; emailEnabled: boolean },
): Promise<void> {
  await withTransaction(database, async (tx) => {
    const user = await requireUser(tx, actor);
    const key = parseItemKey(input.key);
    const note = input.note.trim();
    if (note.length > MAX_NOTE) throw new AppError("validation_failed");
    if (!key) return;
    const [found] = await tx
      .select({ item: workItems, project: projects })
      .from(workItems)
      .innerJoin(projects, eq(projects.id, workItems.projectId))
      .where(
        and(
          eq(projects.organizationId, user.organizationId),
          eq(projects.key, key.projectKey),
          eq(workItems.number, key.number),
        ),
      );
    if (!found) return;
    const { item, project } = found;
    if ((await getItemPermissions(tx, user.id, item.id)).has("project.browse")) return;
    const [{ open }] = await tx
      .select({ open: count() })
      .from(itemAccessRequests)
      .where(
        and(
          eq(itemAccessRequests.requesterUserId, user.id),
          eq(itemAccessRequests.state, "open"),
        ),
      );
    if (open >= MAX_OPEN_REQUESTS) return;
    const [created] = await tx
      .insert(itemAccessRequests)
      .values({
        organizationId: item.organizationId,
        projectId: project.id,
        itemId: item.id,
        requesterUserId: user.id,
        note,
      })
      .onConflictDoNothing()
      .returning({ id: itemAccessRequests.id });
    if (!created) return;
    await writeAuditEvent(tx, { ...about(actor!, project, item.id), event: "items.access-requested", details: {} });

    const answerers = await tx
      .select({ id: users.id, organizationId: users.organizationId })
      .from(users)
      .where(
        and(
          eq(users.organizationId, project.organizationId),
          eq(users.status, "active"),
          ne(users.id, user.id),
          sql`(${holdsOnProject(sql`${users.id}`, project.id, "project.administer")} or (
            exists (select 1 from ${workItemRestrictions} r where r.item_id = ${item.id} and r.set_by_user_id = ${users.id})
            and ${holdsOnItem(sql`${users.id}`, item.id, "items.edit")}
          ))`,
        ),
      );
    for (const person of answerers) {
      await createNotice(tx, person, "item_access_requested", input.emailEnabled);
    }
  });
}

/**
 * Open requests in a project, for its administrators: who asked, the key and the note, and the
 * summary only to an administrator who can view the item (D25). Requests from people who can now
 * see the item are left out.
 */
export async function listProjectAccessRequests(
  database: Database,
  actor: Actor | null,
  projectId: string,
) {
  return withTransaction(database, async (tx) => {
    const { user, project } = await requireProjectPermission(
      tx,
      actor,
      { id: projectId },
      "project.administer",
    );
    const rows = await tx
      .select({
        id: itemAccessRequests.id,
        itemId: workItems.id,
        number: workItems.number,
        summary: sql<string | null>`case when ${holdsOnItem(sql`${user.id}::uuid`, sql`${workItems.id}`, "project.browse")} then ${workItems.summary} end`,
        restricted: sql<boolean>`exists (select 1 from ${workItemRestrictions} r join item_types t on t.id = ${workItems.itemTypeId} where r.item_id = case when t.level = 'subtask' then ${workItems.parentId} else ${workItems.id} end)`,
        requesterName: users.name,
        requesterHasProject: holdsOnProject(sql`${users.id}`, project.id, "project.browse"),
        note: itemAccessRequests.note,
        createdAt: itemAccessRequests.createdAt,
      })
      .from(itemAccessRequests)
      .innerJoin(workItems, eq(workItems.id, itemAccessRequests.itemId))
      .innerJoin(users, eq(users.id, itemAccessRequests.requesterUserId))
      .where(
        and(
          eq(itemAccessRequests.projectId, project.id),
          eq(itemAccessRequests.state, "open"),
          eq(users.status, "active"),
          sql`not ${holdsOnItem(sql`${users.id}`, sql`${workItems.id}`, "project.browse")}`,
        ),
      )
      .orderBy(asc(itemAccessRequests.createdAt));
    return rows.map((row) => ({
      ...row,
      key: formatItemKey(project.key, row.number),
      requesterHasProject: Boolean(row.requesterHasProject),
    }));
  });
}

type RequestRow = typeof itemAccessRequests.$inferSelect;

/**
 * Loads an open request for someone who may answer it: the project's administrators, or whoever set
 * the item's restriction while they can still edit it (C6). Anything else is not found.
 */
async function requireAnswerable(
  tx: Transaction,
  actor: Actor | null,
  requestId: string,
): Promise<{ request: RequestRow; asSetter: boolean; userId: string }> {
  const user = await requireUser(tx, actor);
  const [request] = await tx
    .select()
    .from(itemAccessRequests)
    .where(
      and(
        eq(itemAccessRequests.id, requestId),
        eq(itemAccessRequests.organizationId, user.organizationId),
      ),
    )
    .for("no key update");
  if (!request || request.state !== "open") throw new AppError("not_found");
  const projectPermissions = await getProjectPermissions(tx, user.id, request.projectId);
  const [restriction] = await tx
    .select({ setBy: workItemRestrictions.setByUserId })
    .from(workItemRestrictions)
    .where(eq(workItemRestrictions.itemId, request.itemId));
  const asSetter =
    restriction?.setBy === user.id &&
    (await getItemPermissions(tx, user.id, request.itemId)).has("items.edit");
  if (!asSetter && !projectPermissions.has("project.administer")) throw new AppError("not_found");
  return { request, asSetter, userId: user.id };
}

/** Closes a request without giving access. */
export async function dismissAccessRequest(
  database: Database,
  actor: Actor | null,
  requestId: string,
): Promise<void> {
  await withTransaction(database, async (tx) => {
    const { request, userId } = await requireAnswerable(tx, actor, requestId);
    await tx
      .update(itemAccessRequests)
      .set({ state: "dismissed", resolvedByUserId: userId, resolvedAt: sql`now()` })
      .where(eq(itemAccessRequests.id, request.id));
    const [project] = await tx.select().from(projects).where(eq(projects.id, request.projectId));
    await writeAuditEvent(tx, {
      ...about(actor!, project, request.itemId),
      event: "items.access-request-dismissed",
      details: { userId: request.requesterUserId },
    });
  });
}

/**
 * The person who set a restriction adds the requester to it (C6). The requester must be able to
 * browse the project, or the restriction would give them nothing.
 */
export async function grantAccessRequest(
  database: Database,
  actor: Actor | null,
  requestId: string,
): Promise<void> {
  await withTransaction(database, async (tx) => {
    const { request, asSetter } = await requireAnswerable(tx, actor, requestId);
    if (!asSetter) throw new AppError("forbidden");
    const { user, item, project } = await requireItemPermission(
      tx,
      actor,
      { id: request.itemId },
      "items.edit",
      { lock: true },
    );
    const [requester] = await tx
      .select({ id: users.id })
      .from(users)
      .where(
        and(
          eq(users.id, request.requesterUserId),
          eq(users.status, "active"),
          holdsOnProject(sql`${users.id}`, project.id, "project.browse"),
        ),
      );
    if (!requester) throw new AppError("validation_failed");
    await tx
      .insert(workItemRestrictionMembers)
      .values({ organizationId: item.organizationId, itemId: item.id, userId: requester.id })
      .onConflictDoNothing();
    await tx
      .update(itemAccessRequests)
      .set({ state: "granted", resolvedByUserId: user.id, resolvedAt: sql`now()` })
      .where(eq(itemAccessRequests.id, request.id));
    await writeHistory(tx, item, user.id, [{ field: "restriction", from: true, to: true }]);
    await writeAuditEvent(tx, {
      ...about(actor!, project, item.id),
      event: "items.access-request-granted",
      details: { userId: requester.id },
    });
    await announceItemChange(tx, {
      projectId: project.id,
      itemId: item.id,
      parentId: item.parentId,
      change: "restricted",
    });
  });
}
