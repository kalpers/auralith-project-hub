import { and, asc, eq, or } from "drizzle-orm";

import type { Database } from "@/db";
import {
  itemTypes,
  linkTypes,
  workItemComponents,
  workItemLabels,
  workItemLinks,
  workItemRestrictionMembers,
  workItemRestrictions,
  workItems,
  workItemVersions,
} from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import { runIdempotent } from "@/infrastructure/idempotency/run-idempotent";
import { withTransaction, type Transaction } from "@/infrastructure/transactions/with-transaction";
import { writeAuditEvent } from "@/modules/auditing/write-audit-event";
import { activeFields, readFieldValues } from "@/modules/fields/field-values";
import { announceItemChange } from "@/modules/live-updates/live-events";
import { requireUser, type Actor } from "@/modules/permissions/authorize";
import { itemFilter, requireItemPermission } from "@/modules/permissions/item-access";
import { requireProjectPermission } from "@/modules/permissions/project-access";
import { SUBTASK_LIMIT } from "@/modules/projects/lifecycle-rules";
import { formatDuration } from "@/modules/time-tracking/time-rules";
import { readRichText } from "@/modules/work-items/content";
import { formatItemKey, MAX_LINKS, normalizeSummary, storedLink } from "@/modules/work-items/item-rules";
import { announceLinkedItems } from "@/modules/work-items/links";
import { createItemIn, enabledTypes, type CreateItemInput } from "@/modules/work-items/work-items";

type ItemRow = typeof workItems.$inferSelect;

export type CloneInput = {
  itemId: string;
  /** The project the copy goes to; the item's own when not given. */
  targetProjectId?: string;
  summary: string;
  includeSubtasks: boolean;
  includeLinks: boolean;
  requestKey: string;
};

/**
 * Copies an item (2.7, Phase 18 D9 to D12): its summary (as the person edited it), description,
 * type, priority, assignee, labels, dates, estimate and custom field values, and optionally its
 * subtasks and links. Never comments, history, work logs, attachments, sprint or status: the copy
 * starts in the workflow's initial status, reported by the person cloning. It is linked to the
 * original with "clones" when they can view it. Items go through the create command, so every rule
 * of creating applies. One transaction; a retry with the same key makes one copy.
 */
export async function cloneItem(database: Database, actor: Actor | null, input: CloneInput): Promise<{ key: string }> {
  return withTransaction(database, async (tx) => {
    const user = await requireUser(tx, actor);
    const { newItemId } = await runIdempotent(tx, {
      organizationId: user.organizationId,
      actorUserId: user.id,
      operation: "items.clone",
      key: input.requestKey,
      input: {
        itemId: input.itemId,
        targetProjectId: input.targetProjectId ?? null,
        summary: input.summary,
        includeSubtasks: input.includeSubtasks,
        includeLinks: input.includeLinks,
      },
      authorize: async () => {
        await requireItemPermission(tx, actor, { id: input.itemId }, "project.browse");
      },
      execute: async () => ({ newItemId: await copy(tx, actor!, input) }),
    });
    const [copied] = await tx
      .select({ number: workItems.number, projectId: workItems.projectId })
      .from(workItems)
      .where(eq(workItems.id, newItemId));
    const { project } = await requireItemPermission(tx, actor, { id: newItemId }, "project.browse");
    return { key: formatItemKey(project.key, copied.number) };
  });
}

async function copy(tx: Transaction, actor: Actor, input: CloneInput): Promise<string> {
  const source = await requireItemPermission(tx, actor, { id: input.itemId }, "project.browse");
  const { user } = source;
  const targetProjectId = input.targetProjectId ?? source.project.id;
  const sameProject = targetProjectId === source.project.id;
  const target = await requireProjectPermission(tx, actor, { id: targetProjectId }, "items.create");
  // A subtask is copied beside its own parent, in its own project.
  if (source.level === "subtask" && !sameProject) throw new AppError("not_possible");
  const summary = normalizeSummary(input.summary);
  if (!summary) throw new AppError("validation_failed");
  if (!(await enabledTypes(tx, targetProjectId)).some((type) => type.id === source.item.itemTypeId)) {
    throw new AppError("not_possible");
  }

  const subtasks =
    input.includeSubtasks && source.level !== "subtask"
      ? await tx
          .select({ item: workItems })
          .from(workItems)
          .innerJoin(itemTypes, eq(itemTypes.id, workItems.itemTypeId))
          .where(
            and(
              eq(workItems.parentId, source.item.id),
              eq(itemTypes.level, "subtask"),
              itemFilter(user.id, "project.browse", source.project.id),
            ),
          )
          .orderBy(asc(workItems.number))
          .then((rows) => rows.map((row) => row.item))
      : [];
  if (subtasks.length > SUBTASK_LIMIT) throw new AppError("not_possible");

  const may = target.permissions;
  const make = async (item: ItemRow, overrides: Partial<CreateItemInput>, key: string) =>
    createItemIn(tx, actor, {
      ...(await asCreateInput(tx, item, source.project.estimateUnit, target.project.estimateUnit, targetProjectId, may.has("items.assign"))),
      ...overrides,
      requestKey: key,
    });

  const restriction = source.level !== "subtask" ? await sourceRestriction(tx, source.item.id, user.id) : null;
  const root = await make(
    source.item,
    {
      summary,
      // A copy keeps the epic or the parent only inside the same project (D9).
      parentId: sameProject ? source.item.parentId : null,
      // Only people, and only inside the same project: a group offered to the original's setter may not
      // be offered to this person, and other projects' members may not see the copy. Narrower is safe (D9).
      restriction:
        restriction && may.has("items.edit")
          ? { userIds: sameProject ? restriction.userIds : [user.id], groupIds: [] }
          : null,
    },
    `${input.requestKey}:root`,
  );
  let n = 0;
  for (const subtask of subtasks) {
    n += 1;
    await make(subtask, { parentId: root.itemId, restriction: null }, `${input.requestKey}:sub:${n}`);
  }

  // "Clones" the original, when the cloner can view it, which they can (D10).
  const [clones] = await tx
    .select({ id: linkTypes.id })
    .from(linkTypes)
    .where(and(eq(linkTypes.organizationId, user.organizationId), eq(linkTypes.builtIn, "clones")));
  let linked = 0;
  if (clones) {
    await tx.insert(workItemLinks).values({
      organizationId: user.organizationId,
      linkTypeId: clones.id,
      ...storedLink(false, root.itemId, source.item.id),
      createdByUserId: user.id,
    });
    linked += 1;
  }
  if (input.includeLinks) linked += await copyLinks(tx, user.id, source.item.id, root.itemId, clones?.id);
  await announceLinkedItems(tx, root.itemId);
  await announceItemChange(tx, {
    projectId: source.project.id,
    itemId: source.item.id,
    parentId: source.item.parentId,
    change: "updated",
  });
  await writeAuditEvent(tx, {
    organizationId: user.organizationId,
    actor: { type: "user", userId: user.id },
    target: { type: "work-item", id: root.itemId },
    sbuId: target.project.sbuId,
    requestId: actor.requestId,
    event: "items.cloned",
    details: { sourceItemId: source.item.id, toProjectId: targetProjectId, subtasks: subtasks.length, links: linked },
  });
  return root.itemId;
}

/** Who the original is restricted to, always with the person cloning. Null when it isn't restricted. */
async function sourceRestriction(tx: Transaction, itemId: string, cloner: string) {
  const [held] = await tx.select({ itemId: workItemRestrictions.itemId }).from(workItemRestrictions).where(eq(workItemRestrictions.itemId, itemId));
  if (!held) return null;
  const members = await tx
    .select({ userId: workItemRestrictionMembers.userId, groupId: workItemRestrictionMembers.groupId })
    .from(workItemRestrictionMembers)
    .where(eq(workItemRestrictionMembers.itemId, itemId));
  return {
    userIds: [...new Set([cloner, ...members.flatMap((member) => (member.userId ? [member.userId] : []))])],
    groupIds: members.flatMap((member) => (member.groupId ? [member.groupId] : [])),
  };
}

/** The create command's input for a copy of this item in the target project. */
async function asCreateInput(
  tx: Transaction,
  item: ItemRow,
  sourceUnit: string,
  targetUnit: string,
  targetProjectId: string,
  mayAssign: boolean,
): Promise<Omit<CreateItemInput, "requestKey">> {
  const sameProject = targetProjectId === item.projectId;
  const labels = (await tx.select({ label: workItemLabels.label }).from(workItemLabels).where(eq(workItemLabels.itemId, item.id))).map(
    (row) => row.label,
  );
  // Custom fields the target uses for the type; others stay behind (D11).
  const fields = await activeFields(tx, targetProjectId, item.itemTypeId);
  const values = (await readFieldValues(tx, [item.id], fields.map((field) => field.id))).get(item.id) ?? {};
  const customFields = Object.fromEntries(Object.entries(values).filter(([, value]) => value !== null));
  const lists = sameProject
    ? {
        components: (await tx.select({ id: workItemComponents.componentId }).from(workItemComponents).where(eq(workItemComponents.itemId, item.id))).map((row) => row.id),
        versions: await tx.select({ id: workItemVersions.versionId, kind: workItemVersions.kind }).from(workItemVersions).where(eq(workItemVersions.itemId, item.id)),
      }
    : { components: [], versions: [] };
  const sameUnit = sourceUnit === targetUnit;
  return {
    projectId: targetProjectId,
    itemTypeId: item.itemTypeId,
    summary: item.summary,
    description: readRichText(item.descriptionSchema, item.description),
    priorityId: item.priorityId,
    assigneeUserId: mayAssign ? item.assigneeUserId : null,
    labels,
    dueDate: item.dueDate,
    startDate: item.startDate,
    parentId: null,
    restriction: null,
    estimate: sameUnit ? item.estimate : null,
    originalEstimate: sameUnit && item.originalEstimateMinutes !== null ? formatDuration(item.originalEstimateMinutes) : null,
    fields: customFields,
    components: lists.components,
    fixVersions: lists.versions.filter((version) => version.kind === "fix").map((version) => version.id),
    affectsVersions: lists.versions.filter((version) => version.kind === "affects").map((version) => version.id),
  };
}

/** The original's other links, copied to the copy where the other end is one the cloner can view (D10). */
async function copyLinks(
  tx: Transaction,
  userId: string,
  fromId: string,
  toId: string,
  skipType: string | undefined,
): Promise<number> {
  const rows = await tx
    .select({ link: workItemLinks, symmetric: linkTypes.symmetric })
    .from(workItemLinks)
    .innerJoin(linkTypes, eq(linkTypes.id, workItemLinks.linkTypeId))
    .where(or(eq(workItemLinks.sourceItemId, fromId), eq(workItemLinks.targetItemId, fromId)))
    .limit(MAX_LINKS);
  let copied = 0;
  for (const { link, symmetric } of rows) {
    if (link.linkTypeId === skipType) continue;
    const otherId = link.sourceItemId === fromId ? link.targetItemId : link.sourceItemId;
    const [viewable] = await tx
      .select({ id: workItems.id })
      .from(workItems)
      .where(and(eq(workItems.id, otherId), itemFilter(userId, "project.browse")));
    if (!viewable) continue;
    const [from, to] = link.sourceItemId === fromId ? [toId, otherId] : [otherId, toId];
    const stored = storedLink(symmetric, from, to);
    const added = await tx
      .insert(workItemLinks)
      .values({ organizationId: link.organizationId, linkTypeId: link.linkTypeId, ...stored, createdByUserId: userId })
      .onConflictDoNothing()
      .returning({ id: workItemLinks.id });
    copied += added.length;
  }
  return copied;
}

