import { and, asc, eq, inArray, isNull, notInArray, sql } from "drizzle-orm";

import type { Database } from "@/db";
import {
  customFields,
  itemAccessRequests,
  itemComments,
  itemKeyHistory,
  itemSearchEntries,
  itemTypes,
  notifications,
  projectComponents,
  projects,
  projectVersions,
  resolutions,
  users,
  workflowStatuses,
  workItemComponents,
  workItemFieldValues,
  workItems,
  workItemVersions,
} from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import { runIdempotent } from "@/infrastructure/idempotency/run-idempotent";
import { withTransaction, type Transaction } from "@/infrastructure/transactions/with-transaction";
import { writeAuditEvent } from "@/modules/auditing/write-audit-event";
import { lockRanks, rankForNewItem } from "@/modules/boards/item-ranks";
import { rankBetween } from "@/modules/boards/rank";
import { activeFields } from "@/modules/fields/field-values";
import { announceItemChange } from "@/modules/live-updates/live-events";
import { requireUser, type Actor, type AuthorizedUser } from "@/modules/permissions/authorize";
import { holdsOnItem, requireItemPermission, type AuthorizedItem } from "@/modules/permissions/item-access";
import { holdsOnProject, requireProjectPermission } from "@/modules/permissions/project-access";
import { mapStatus, planMoveDrops, SUBTASK_LIMIT, type MoveDrop } from "@/modules/projects/lifecycle-rules";
import { refreshItemEntry } from "@/modules/search/entries";
import { writeHistory, type HistoryEntry } from "@/modules/work-items/history";
import { formatItemKey } from "@/modules/work-items/item-rules";
import { enabledTypes } from "@/modules/work-items/work-items";
import { DEFAULT_RESOLUTION_RANK } from "@/modules/workflows/workflow-rules";
import { loadWorkflow } from "@/modules/workflows/workflows";

type ProjectRow = typeof projects.$inferSelect;
type ItemRow = typeof workItems.$inferSelect;

export type MovePreview = {
  item: { id: string; key: string };
  target: { id: string; key: string; name: string };
  /** What the item gives up, for the mover to confirm (2.8). Empty when everything fits. */
  drops: MoveDrop[];
  /** Why it can't move as it is, if it can't. */
  blocked: "same-project" | "subtask" | "type-unavailable" | "too-many-subtasks" | null;
  subtasks: number;
};

/**
 * The projects someone could move an item to, or copy it to: ones they can create items in. A move
 * needs "edit items" on the item and leaves out its own project; a copy needs only to view it.
 */
export async function listMoveTargets(
  database: Database,
  actor: Actor | null,
  input: { itemId: string; forCopy?: boolean },
): Promise<{ id: string; key: string; name: string }[]> {
  return withTransaction(database, async (tx) => {
    const { user, project } = await requireItemPermission(
      tx,
      actor,
      { id: input.itemId },
      input.forCopy ? "project.browse" : "items.edit",
    );
    return tx
      .select({ id: projects.id, key: projects.key, name: projects.name })
      .from(projects)
      .where(
        and(
          eq(projects.organizationId, user.organizationId),
          isNull(projects.archivedAt),
          input.forCopy ? undefined : sql`${projects.id} <> ${project.id}`,
          holdsOnProject(sql`${user.id}::uuid`, sql`${projects.id}`, "items.create"),
        ),
      )
      .orderBy(asc(projects.key));
  });
}

type Plan = {
  user: AuthorizedUser;
  source: AuthorizedItem;
  target: ProjectRow;
  subtasks: ItemRow[];
  statusFor: (item: ItemRow) => Promise<{ id: string; category: "todo" | "in-progress" | "done"; name: string; from: string }>;
  preview: MovePreview;
  componentIds: string[];
  versionIds: { id: string; kind: "fix" | "affects" }[];
};

/** Everything a move decides, shared by the preview and the move itself. */
async function plan(
  tx: Transaction,
  actor: Actor | null,
  input: { itemId: string; targetProjectId: string },
  lock: boolean,
): Promise<Plan> {
  const source = await requireItemPermission(tx, actor, { id: input.itemId }, "items.edit", { lock });
  const { user } = source;
  const targetAuth = await requireProjectPermission(tx, actor, { id: input.targetProjectId }, "items.create");
  const target = targetAuth.project;
  const item = source.item;
  const key = formatItemKey(source.project.key, item.number);
  const summary = { item: { id: item.id, key }, target: { id: target.id, key: target.key, name: target.name } };
  const refuse = (blocked: NonNullable<MovePreview["blocked"]>): Plan => ({
    user,
    source,
    target,
    subtasks: [],
    statusFor: async () => {
      throw new AppError("not_possible");
    },
    preview: { ...summary, drops: [], blocked, subtasks: 0 },
    componentIds: [],
    versionIds: [],
  });
  if (target.id === source.project.id) return refuse("same-project");
  // A subtask moves with its parent (D13).
  if (source.level === "subtask") return refuse("subtask");

  const subtasks = await tx
    .select({ item: workItems })
    .from(workItems)
    .innerJoin(itemTypes, eq(itemTypes.id, workItems.itemTypeId))
    .where(and(eq(workItems.parentId, item.id), eq(itemTypes.level, "subtask"), isNull(workItems.deletedAt)))
    .orderBy(asc(workItems.number))
    .then((rows) => rows.map((row) => row.item));
  if (subtasks.length > SUBTASK_LIMIT) return refuse("too-many-subtasks");

  // The target must use the item's type, and its subtasks' (D13).
  const allowedTypes = new Set((await enabledTypes(tx, target.id)).map((type) => type.id));
  if (![item, ...subtasks].every((one) => allowedTypes.has(one.itemTypeId))) return refuse("type-unavailable");

  // Status by name in the target workflow, else its initial status (D13).
  const workflow = await loadWorkflow(tx, target.id);
  const live = workflow.statuses.filter((status) => !status.removed);
  const initial = live.find((status) => status.isInitial)!;
  const names = new Map(
    (
      await tx
        .select({ id: workflowStatuses.id, name: workflowStatuses.name })
        .from(workflowStatuses)
        .where(inArray(workflowStatuses.id, [...new Set([item, ...subtasks].map((one) => one.statusId))]))
    ).map((row) => [row.id, row.name]),
  );
  const statusFor = async (one: ItemRow) => {
    const from = names.get(one.statusId) ?? "";
    const chosen = mapStatus(from, live, initial.id) ?? initial;
    return { id: chosen.id, category: chosen.category as "todo" | "in-progress" | "done", name: chosen.name, from };
  };
  const mapped = await statusFor(item);

  // What stays behind: the project's own lists, and fields the target doesn't use for the type.
  const components = await tx
    .select({ id: projectComponents.id, name: projectComponents.name })
    .from(workItemComponents)
    .innerJoin(projectComponents, eq(projectComponents.id, workItemComponents.componentId))
    .where(eq(workItemComponents.itemId, item.id));
  const versions = await tx
    .select({ id: projectVersions.id, name: projectVersions.name, kind: workItemVersions.kind })
    .from(workItemVersions)
    .innerJoin(projectVersions, eq(projectVersions.id, workItemVersions.versionId))
    .where(eq(workItemVersions.itemId, item.id));
  const targetFields = new Set((await activeFields(tx, target.id, item.itemTypeId)).map((field) => field.id));
  const held = await tx
    .selectDistinct({ id: customFields.id, name: customFields.name })
    .from(workItemFieldValues)
    .innerJoin(customFields, eq(customFields.id, workItemFieldValues.fieldId))
    .where(eq(workItemFieldValues.itemId, item.id));
  const sourceActive = new Set((await activeFields(tx, source.project.id, item.itemTypeId)).map((field) => field.id));
  const unusedFields = held
    .filter((field) => sourceActive.has(field.id) && !targetFields.has(field.id))
    .map((field) => field.name);

  let assigneeName: string | null = null;
  let assigneeUnavailable = false;
  if (item.assigneeUserId) {
    const [person] = await tx
      .select({
        name: users.name,
        can: holdsOnProject(sql`${users.id}`, target.id, "items.be-assigned"),
      })
      .from(users)
      .where(eq(users.id, item.assigneeUserId));
    assigneeName = person?.name ?? null;
    assigneeUnavailable = !person?.can;
  }

  return {
    user,
    source,
    target,
    subtasks,
    statusFor,
    preview: {
      ...summary,
      drops: planMoveDrops({
        components: components.map((row) => row.name),
        versions: versions.map((row) => row.name),
        unusedFields,
        hasEpic: source.level === "standard" && item.parentId !== null,
        inSprint: item.sprintId !== null,
        assigneeUnavailable,
        assigneeName,
        statusChange: mapped.from.toLowerCase() === mapped.name.toLowerCase() ? null : { from: mapped.from, to: mapped.name },
      }),
      blocked: null,
      subtasks: subtasks.length,
    },
    componentIds: components.map((row) => row.id),
    versionIds: versions.map((row) => ({ id: row.id, kind: row.kind })),
  };
}

/**
 * What moving an item to another project would change, for the mover to read before confirming
 * (2.8, D13). Changes nothing. The same permissions as the move.
 */
export async function previewMove(
  database: Database,
  actor: Actor | null,
  input: { itemId: string; targetProjectId: string },
): Promise<MovePreview> {
  return withTransaction(database, async (tx) => (await plan(tx, actor, input, false)).preview);
}

export type MoveInput = { itemId: string; targetProjectId: string; requestKey: string };

/**
 * Moves an item, with its subtasks, to another project (2.8, D13 to D16): a new key there and a
 * redirect from the old one. It keeps its history, comments, work logs, attachments, links and
 * watchers. Its sprint, components, versions and epic stay behind, and a status the target
 * workflow doesn't have becomes its initial one. One transaction; a retry with the same key moves
 * it once.
 */
export async function moveItem(database: Database, actor: Actor | null, input: MoveInput): Promise<{ key: string }> {
  return withTransaction(database, async (tx) => {
    const user = await requireUser(tx, actor);
    // Both projects' ranks, in a fixed order, before any row lock (Phase 7 D16).
    const [source] = await tx
      .select({ projectId: workItems.projectId })
      .from(workItems)
      .where(and(eq(workItems.id, input.itemId), eq(workItems.organizationId, user.organizationId)));
    const first = [source?.projectId, input.targetProjectId].filter((id): id is string => Boolean(id)).sort();
    for (const id of new Set(first)) await lockRanks(tx, id, "shared");

    let planned: Plan | undefined;
    const { newItemId } = await runIdempotent(tx, {
      organizationId: user.organizationId,
      actorUserId: user.id,
      operation: "items.move",
      key: input.requestKey,
      input: { itemId: input.itemId, targetProjectId: input.targetProjectId },
      authorize: async () => {
        planned = await plan(tx, actor, input, true);
        // A repeat of a move already made finds the item in the target project, which is no refusal:
        // the stored result answers it. A first request for the same project is refused below.
        if (planned.preview.blocked && planned.preview.blocked !== "same-project") throw new AppError("not_possible");
      },
      execute: async () => {
        const context = planned!;
        if (context.preview.blocked) throw new AppError("not_possible");
        await carryOut(tx, actor!, context);
        return { newItemId: input.itemId };
      },
    });
    const [moved] = await tx
      .select({ number: workItems.number, key: projects.key })
      .from(workItems)
      .innerJoin(projects, eq(projects.id, workItems.projectId))
      .where(eq(workItems.id, newItemId));
    return { key: formatItemKey(moved.key, moved.number) };
  });
}

async function carryOut(tx: Transaction, actor: Actor, context: Plan): Promise<void> {
  const { user, source, target, subtasks } = context;
  const sourceProject = source.project;
  const moving = [source.item, ...subtasks];

  // An epic's children stay in their project, without it (Phase 18 D13).
  const detached =
    source.level === "epic"
      ? await tx
          .update(workItems)
          .set({ parentId: null, version: sql`${workItems.version} + 1`, updatedAt: sql`now()` })
          .where(
            and(
              eq(workItems.parentId, source.item.id),
              subtasks.length > 0 ? notInArray(workItems.id, subtasks.map((one) => one.id)) : undefined,
            ),
          )
          .returning({ id: workItems.id, projectId: workItems.projectId, organizationId: workItems.organizationId })
      : [];
  for (const child of detached) {
    await writeHistory(tx, child, user.id, [{ field: "parent", from: source.item.id, to: null }], false);
    await announceItemChange(tx, { projectId: child.projectId, itemId: child.id, parentId: null, change: "updated" });
  }

  // The project's own lists don't follow the item.
  const subtaskIds = subtasks.map((one) => one.id);
  await tx.delete(workItemComponents).where(inArray(workItemComponents.itemId, [source.item.id, ...subtaskIds]));
  await tx.delete(workItemVersions).where(inArray(workItemVersions.itemId, [source.item.id, ...subtaskIds]));

  const [doneResolution] = await tx
    .select({ id: resolutions.id })
    .from(resolutions)
    .where(and(eq(resolutions.organizationId, user.organizationId), eq(resolutions.rank, DEFAULT_RESOLUTION_RANK)));

  // Numbers and ranks for every moving item at once: the counter moves once, the keys follow the
  // project's last one in order, and the lists that follow the item by project change in one
  // statement each, so a move's cost does not grow with its subtasks by much (D27).
  const movingIds = moving.map((one) => one.id);
  const [{ lastNumber }] = await tx
    .update(projects)
    .set({ itemCounter: sql`${projects.itemCounter} + ${moving.length}` })
    .where(eq(projects.id, target.id))
    .returning({ lastNumber: projects.itemCounter });
  const firstNumber = lastNumber - moving.length + 1;
  const ranks: string[] = [];
  let previousRank: string | null = null;
  for (let index = 0; index < moving.length; index += 1) {
    previousRank = index === 0 ? await rankForNewItem(tx, target.id) : rankBetween(previousRank, null);
    ranks.push(previousRank);
  }
  await tx.insert(itemKeyHistory).values(
    moving.map((one) => ({
      organizationId: user.organizationId,
      itemId: one.id,
      oldProjectKey: sourceProject.key,
      oldNumber: one.number,
    })),
  );
  // The project follows the item where it is stored by project (comments, search, notices, requests).
  await tx.update(itemComments).set({ projectId: target.id }).where(inArray(itemComments.itemId, movingIds));
  await tx.update(itemSearchEntries).set({ projectId: target.id }).where(inArray(itemSearchEntries.itemId, movingIds));
  await tx.update(notifications).set({ projectId: target.id }).where(inArray(notifications.itemId, movingIds));
  await tx.update(itemAccessRequests).set({ projectId: target.id }).where(inArray(itemAccessRequests.itemId, movingIds));

  let rootKey = "";
  for (const [index, one] of moving.entries()) {
    const oldKey = formatItemKey(sourceProject.key, one.number);
    const number = firstNumber + index;
    const status = await context.statusFor(one);
    const done = status.category === "done";
    const resolutionId = done ? (one.resolutionId ?? doneResolution?.id ?? null) : null;
    const rank = ranks[index];
    const isRoot = one.id === source.item.id;
    if (isRoot) rootKey = formatItemKey(target.key, number);
    await tx
      .update(workItems)
      .set({
        projectId: target.id,
        number,
        rank,
        statusId: status.id,
        resolutionId,
        statusChangedAt: status.id === one.statusId ? one.statusChangedAt : sql`now()`,
        sprintId: null,
        parentId: isRoot ? null : one.parentId,
        version: sql`${workItems.version} + 1`,
        updatedAt: sql`now()`,
      })
      .where(eq(workItems.id, one.id));

    // The assignee stays only if they can still take it there (D13); decided once the item is there.
    let assigneeCleared = false;
    if (one.assigneeUserId) {
      const [still] = await tx
        .select({ can: holdsOnItem(sql`${one.assigneeUserId}::uuid`, one.id, "items.be-assigned") })
        .from(users)
        .where(eq(users.id, one.assigneeUserId));
      if (!still?.can) {
        assigneeCleared = true;
        await tx.update(workItems).set({ assigneeUserId: null }).where(eq(workItems.id, one.id));
      }
    }

    const entries: HistoryEntry[] = [
      { field: "moved", from: oldKey, to: formatItemKey(target.key, number) },
    ];
    if (status.id !== one.statusId) entries.push({ field: "status", from: one.statusId, to: status.id });
    if ((one.resolutionId ?? null) !== resolutionId) {
      entries.push({ field: "resolution", from: one.resolutionId ?? null, to: resolutionId });
    }
    if (isRoot && one.sprintId) entries.push({ field: "sprint", from: one.sprintId, to: null });
    if (isRoot && one.parentId && source.level === "standard") {
      entries.push({ field: "parent", from: one.parentId, to: null });
    }
    if (isRoot && context.componentIds.length > 0) {
      entries.push({ field: "components", from: [...context.componentIds].sort(), to: [] });
    }
    for (const kind of ["fix", "affects"] as const) {
      const ids = context.versionIds.filter((version) => version.kind === kind).map((version) => version.id).sort();
      if (isRoot && ids.length > 0) {
        entries.push({ field: kind === "fix" ? "fixVersions" : "affectsVersions", from: ids, to: [] });
      }
    }
    if (assigneeCleared) entries.push({ field: "assignee", from: one.assigneeUserId, to: null });
    // Watchers hear about the move of the item itself; its subtasks move quietly (D16).
    await writeHistory(tx, { id: one.id, organizationId: one.organizationId, projectId: target.id }, user.id, entries, isRoot ? {} : false);
    await refreshItemEntry(tx, one.id);
    // Both projects' open screens: the old one loses the card, the new one gains it.
    await announceItemChange(tx, { projectId: sourceProject.id, itemId: one.id, parentId: null, change: "updated" });
    await announceItemChange(tx, { projectId: target.id, itemId: one.id, parentId: isRoot ? null : source.item.id, change: "created" });
  }

  await writeAuditEvent(tx, {
    organizationId: user.organizationId,
    actor: { type: "user", userId: user.id },
    target: { type: "work-item", id: source.item.id },
    sbuId: target.sbuId,
    requestId: actor.requestId,
    event: "items.moved",
    details: {
      fromProjectId: sourceProject.id,
      toProjectId: target.id,
      fromKey: formatItemKey(sourceProject.key, source.item.number),
      toKey: rootKey,
      subtasks: subtasks.length,
    },
  });
}
