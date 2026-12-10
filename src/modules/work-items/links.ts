import { and, asc, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import type { Database } from "@/db";
import { itemTypes, linkTypes, projects, workflowStatuses, workItemLinks, workItems } from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import { withTransaction, type Transaction } from "@/infrastructure/transactions/with-transaction";
import type { Actor } from "@/modules/permissions/authorize";
import {
  holdsOnItem,
  requireItemPermission,
  type AuthorizedItem,
} from "@/modules/permissions/item-access";
import { announceItemChange } from "@/modules/live-updates/live-events";

import { writeHistory } from "./history";
import { BUILT_IN_LINK_KEYS, formatItemKey, linkPhrase, MAX_LINKS, parseItemKey, storedLink } from "./item-rules";
import type { LinkHistoryValue } from "./work-items";

/**
 * Links between items (2.6, Phase 9 D7 to D12). A link is one row read from both ends. Every read
 * shows a link only when the reader can view the item at its other end; nothing says one is hidden.
 */

const other = alias(workItems, "other");
const otherProject = alias(projects, "other_project");
const otherType = alias(itemTypes, "other_type");

/** Built-in types in the order 2.6 lists them; later ones after, by name. */
const builtInOrder = sql`case ${linkTypes.builtIn} ${sql.join(
  BUILT_IN_LINK_KEYS.map((key, index) => sql`when ${key} then ${index}`),
  sql` `,
)} end`;

async function organizationLinkTypes(tx: Transaction, organizationId: string) {
  return tx
    .select({
      id: linkTypes.id,
      builtIn: linkTypes.builtIn,
      name: linkTypes.name,
      outward: linkTypes.outward,
      inward: linkTypes.inward,
      symmetric: linkTypes.symmetric,
    })
    .from(linkTypes)
    .where(and(eq(linkTypes.organizationId, organizationId), isNull(linkTypes.archivedAt)))
    .orderBy(asc(linkTypes.createdAt), asc(builtInOrder), asc(linkTypes.name));
}

/** An item's links whose other end the reader can view, grouped by phrase (D10). */
export async function listItemLinks(database: Database, actor: Actor | null, itemId: string) {
  return withTransaction(database, async (tx) => {
    const { user, item, permissions } = await requireItemPermission(tx, actor, { id: itemId }, "project.browse");
    const otherEnd = sql`case when ${workItemLinks.sourceItemId} = ${item.id} then ${workItemLinks.targetItemId} else ${workItemLinks.sourceItemId} end`;
    const rows = await tx
      .select({
        id: workItemLinks.id,
        sourceItemId: workItemLinks.sourceItemId,
        linkTypeId: workItemLinks.linkTypeId,
        outward: linkTypes.outward,
        inward: linkTypes.inward,
        builtIn: linkTypes.builtIn,
        otherId: other.id,
        otherNumber: other.number,
        otherSummary: other.summary,
        otherProjectKey: otherProject.key,
        otherTypeName: otherType.name,
        otherTypeIcon: otherType.icon,
        statusName: workflowStatuses.name,
        statusCategory: workflowStatuses.category,
      })
      .from(workItemLinks)
      .innerJoin(linkTypes, eq(linkTypes.id, workItemLinks.linkTypeId))
      .innerJoin(other, eq(other.id, otherEnd))
      .innerJoin(otherProject, eq(otherProject.id, other.projectId))
      .innerJoin(otherType, eq(otherType.id, other.itemTypeId))
      .innerJoin(workflowStatuses, eq(workflowStatuses.id, other.statusId))
      .where(
        and(
          or(eq(workItemLinks.sourceItemId, item.id), eq(workItemLinks.targetItemId, item.id)),
          holdsOnItem(sql`${user.id}::uuid`, sql`${other.id}`, "project.browse"),
        ),
      )
      .orderBy(asc(linkTypes.createdAt), asc(otherProject.key), asc(other.number));
    const mayEdit = permissions.has("items.edit");
    return {
      mayEdit,
      types: mayEdit ? await organizationLinkTypes(tx, item.organizationId) : [],
      links: rows.map((row) => ({
        id: row.id,
        phrase: linkPhrase(row, row, item.id),
        blocks: row.builtIn === "blocks",
        item: {
          id: row.otherId,
          key: formatItemKey(row.otherProjectKey, row.otherNumber),
          summary: row.otherSummary,
          typeName: row.otherTypeName,
          typeIcon: row.otherTypeIcon,
          statusName: row.statusName,
          statusCategory: row.statusCategory,
        },
      })),
    };
  });
}

/** A search text as a `like` pattern, or null when it is too short. */
function pattern(query: string): string | null {
  const text = query.trim();
  if ([...text].length < 2) return null;
  return `%${text.toLowerCase().replace(/[\\%_]/g, "\\$&")}%`;
}

/**
 * Items to link to (D10): for people who can edit the item, items they can view in any project they
 * can browse, by key or summary, at most 20. The item itself is left out.
 */
export async function findLinkTargets(
  database: Database,
  actor: Actor | null,
  input: { itemId: string; query: string },
) {
  return withTransaction(database, async (tx) => {
    const { user, item } = await requireItemPermission(tx, actor, { id: input.itemId }, "items.edit");
    const words = pattern(input.query);
    if (!words) return [];
    const key = parseItemKey(input.query);
    const matches = key
      ? or(
          and(eq(projects.key, key.projectKey), eq(workItems.number, key.number)),
          sql`lower(${workItems.summary}) like ${words}`,
        )
      : sql`lower(${workItems.summary}) like ${words}`;
    const rows = await tx
      .select({
        id: workItems.id,
        number: workItems.number,
        summary: workItems.summary,
        projectKey: projects.key,
        typeName: itemTypes.name,
        typeIcon: itemTypes.icon,
      })
      .from(workItems)
      .innerJoin(projects, eq(projects.id, workItems.projectId))
      .innerJoin(itemTypes, eq(itemTypes.id, workItems.itemTypeId))
      .where(
        and(
          eq(workItems.organizationId, user.organizationId),
          sql`${workItems.id} <> ${item.id}`,
          matches,
          holdsOnItem(sql`${user.id}::uuid`, sql`${workItems.id}`, "project.browse"),
        ),
      )
      .orderBy(
        key ? desc(sql`${projects.key} = ${key.projectKey} and ${workItems.number} = ${key.number}`) : asc(sql`1`),
        desc(workItems.updatedAt),
        asc(workItems.id),
      )
      .limit(20);
    return rows.map((row) => ({
      id: row.id,
      key: formatItemKey(row.projectKey, row.number),
      summary: row.summary,
      typeName: row.typeName,
      typeIcon: row.typeIcon,
    }));
  });
}

/**
 * Both ends of a link, locked in ID order so two changes to the same pair take turns: "edit items"
 * on the item it is done from, and view on the other (D9). A hidden other end is not found, the same
 * as a missing one.
 */
async function lockEnds(
  tx: Transaction,
  actor: Actor | null,
  itemId: string,
  otherId: string,
): Promise<{ item: AuthorizedItem; other: AuthorizedItem }> {
  const found = new Map<string, AuthorizedItem>();
  for (const id of [itemId, otherId].sort()) {
    found.set(
      id,
      await requireItemPermission(tx, actor, { id }, id === itemId ? "items.edit" : "project.browse", {
        lock: true,
      }),
    );
  }
  return { item: found.get(itemId)!, other: found.get(otherId)! };
}

async function linkCount(tx: Transaction, itemId: string): Promise<number> {
  const [{ total }] = await tx
    .select({ total: sql<number>`count(*)::int` })
    .from(workItemLinks)
    .where(or(eq(workItemLinks.sourceItemId, itemId), eq(workItemLinks.targetItemId, itemId)));
  return total;
}

/** History on both ends, and their live events (D12, D21). IDs only. */
async function recordLink(
  tx: Transaction,
  userId: string,
  ends: { item: AuthorizedItem; other: AuthorizedItem },
  link: { linkTypeId: string; sourceItemId: string },
  change: "added" | "removed",
): Promise<void> {
  for (const [self, far] of [
    [ends.item, ends.other],
    [ends.other, ends.item],
  ] as const) {
    const value: LinkHistoryValue = {
      linkTypeId: link.linkTypeId,
      itemId: far.item.id,
      outward: link.sourceItemId === self.item.id,
    };
    await writeHistory(tx, self.item, userId, [
      { field: "link", from: change === "removed" ? value : null, to: change === "added" ? value : null },
    ]);
    // Only the item the person edited counts as updated; the other end was only viewed (D9).
    if (self === ends.item) {
      await tx
        .update(workItems)
        .set({ version: sql`${workItems.version} + 1`, updatedAt: sql`now()` })
        .where(eq(workItems.id, self.item.id));
    }
    await announceItemChange(tx, {
      projectId: self.project.id,
      itemId: self.item.id,
      parentId: self.item.parentId,
      change: "updated",
    });
  }
}

export type LinkResult = { outcome: "linked" | "exists" | "too-many" };

/**
 * Links an item to another (D8, D9): "edit items" on this one, view on the other, in any project of
 * the organization. `outward` reads from this item ("this blocks that"). An existing link is
 * returned as it is. At most 500 links on each item, hidden ones counted (D11).
 */
export async function addItemLink(
  database: Database,
  actor: Actor | null,
  input: { itemId: string; linkTypeId: string; otherItemId: string; outward: boolean },
): Promise<LinkResult> {
  return withTransaction(database, async (tx) => {
    if (input.itemId === input.otherItemId) {
      await requireItemPermission(tx, actor, { id: input.itemId }, "items.edit");
      throw new AppError("validation_failed");
    }
    const ends = await lockEnds(tx, actor, input.itemId, input.otherItemId);
    const user = ends.item.user;
    const [type] = await tx
      .select()
      .from(linkTypes)
      .where(
        and(
          eq(linkTypes.id, input.linkTypeId),
          eq(linkTypes.organizationId, user.organizationId),
          isNull(linkTypes.archivedAt),
        ),
      );
    if (!type) throw new AppError("validation_failed");
    const [from, to] = input.outward || type.symmetric
      ? [input.itemId, input.otherItemId]
      : [input.otherItemId, input.itemId];
    const stored = storedLink(type.symmetric, from, to);
    const [existing] = await tx
      .select({ id: workItemLinks.id })
      .from(workItemLinks)
      .where(
        and(
          eq(workItemLinks.linkTypeId, type.id),
          eq(workItemLinks.sourceItemId, stored.sourceItemId),
          eq(workItemLinks.targetItemId, stored.targetItemId),
        ),
      );
    if (existing) return { outcome: "exists" };
    if ((await linkCount(tx, input.itemId)) >= MAX_LINKS || (await linkCount(tx, input.otherItemId)) >= MAX_LINKS) {
      return { outcome: "too-many" };
    }
    await tx.insert(workItemLinks).values({
      organizationId: user.organizationId,
      linkTypeId: type.id,
      ...stored,
      createdByUserId: user.id,
    });
    await recordLink(tx, user.id, ends, { linkTypeId: type.id, sourceItemId: stored.sourceItemId }, "added");
    return { outcome: "linked" };
  });
}

/**
 * Removes a link from either end, under the same rule as adding it (D9). A link whose other end the
 * person can't view is not found, as a missing one.
 */
export async function removeItemLink(
  database: Database,
  actor: Actor | null,
  input: { itemId: string; linkId: string },
): Promise<void> {
  await withTransaction(database, async (tx) => {
    // Authorized on this item before anything about the link is read.
    const { item } = await requireItemPermission(tx, actor, { id: input.itemId }, "items.edit");
    const [link] = await tx
      .select()
      .from(workItemLinks)
      .where(
        and(
          eq(workItemLinks.id, input.linkId),
          or(eq(workItemLinks.sourceItemId, item.id), eq(workItemLinks.targetItemId, item.id)),
        ),
      );
    if (!link) throw new AppError("not_found");
    const otherId = link.sourceItemId === item.id ? link.targetItemId : link.sourceItemId;
    const ends = await lockEnds(tx, actor, item.id, otherId);
    const deleted = await tx
      .delete(workItemLinks)
      .where(eq(workItemLinks.id, link.id))
      .returning({ id: workItemLinks.id });
    // Removed by someone else meanwhile.
    if (deleted.length === 0) throw new AppError("not_found");
    await recordLink(tx, ends.item.user.id, ends, link, "removed");
  });
}

/** "Blocks" links between the given items, as blocker and blocked (6.4). For the timeline. */
export async function blockingLinks(tx: Transaction, itemIds: readonly string[]) {
  if (itemIds.length === 0) return [];
  return tx
    .select({ from: workItemLinks.sourceItemId, to: workItemLinks.targetItemId })
    .from(workItemLinks)
    .innerJoin(linkTypes, eq(linkTypes.id, workItemLinks.linkTypeId))
    .where(
      and(
        eq(linkTypes.builtIn, "blocks"),
        inArray(workItemLinks.sourceItemId, [...itemIds]),
        inArray(workItemLinks.targetItemId, [...itemIds]),
      ),
    );
}

/**
 * Tells the open screens of every item linked to this one that it changed, after a restriction
 * change (D21): their links list may gain or lose this item. Each event is the linked item's own,
 * rechecked per reader on that item, so nothing about this item reaches someone who can't view it.
 */
export async function announceLinkedItems(tx: Transaction, itemId: string): Promise<void> {
  const linked = await tx
    .selectDistinct({ id: workItems.id, projectId: workItems.projectId, parentId: workItems.parentId })
    .from(workItemLinks)
    .innerJoin(
      workItems,
      eq(
        workItems.id,
        sql`case when ${workItemLinks.sourceItemId} = ${itemId} then ${workItemLinks.targetItemId} else ${workItemLinks.sourceItemId} end`,
      ),
    )
    .where(or(eq(workItemLinks.sourceItemId, itemId), eq(workItemLinks.targetItemId, itemId)));
  for (const item of linked) {
    await announceItemChange(tx, { projectId: item.projectId, itemId: item.id, parentId: item.parentId, change: "updated" });
  }
}
