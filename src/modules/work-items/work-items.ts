import { and, asc, count, desc, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import { photosOf } from "@/modules/organization/profiles";
import { alias } from "drizzle-orm/pg-core";

import type { Database } from "@/db";
import {
  itemAccessRequests,
  itemTypes,
  linkTypes,
  priorities,
  projectItemTypes,
  projects,
  resolutions,
  sprints,
  users,
  workflowStatuses,
  workItemFieldValues,
  workItemHistory,
  workItemLabels,
  workItemRestrictions,
  workItems,
} from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import { runIdempotent } from "@/infrastructure/idempotency/run-idempotent";
import type { JsonValue } from "@/infrastructure/idempotency/request-hash";
import { withTransaction, type Transaction } from "@/infrastructure/transactions/with-transaction";
import { requireUser, type Actor } from "@/modules/permissions/authorize";
import {
  holdsOnItem,
  itemFilter,
  requireItemPermission,
  type AuthorizedItem,
  type ItemRef,
  type ItemRow,
} from "@/modules/permissions/item-access";
import { holdsOnProject, requireProjectPermission } from "@/modules/permissions/project-access";
import {
  PROJECT_PERMISSIONS,
  type ProjectPermission,
} from "@/modules/permissions/project-permissions";
import { lockRanks, rankForNewItem } from "@/modules/boards/item-ranks";
import { lockSprintForPlanning, plannableSprints } from "@/modules/sprints/sprints";
import { announceItemChange } from "@/modules/live-updates/live-events";
import {
  attachmentNames,
  attachPendingUploads,
  listItemAttachments,
  maxUploadMegabytes,
  mayRemoveAttachment,
  settleImages,
  settleItemImages,
} from "@/modules/files/attachments";
import { createFormFields, historyNames, itemFieldsView, writeNewItemFields } from "@/modules/fields/field-values";
import { commentImageBodies } from "@/modules/comments/comments";
import { isDocument, newlyMentioned } from "@/modules/notifications/notification-rules";
import { autoWatch } from "@/modules/notifications/watching";
import { itemTime } from "@/modules/time-tracking/work-logs";
import { formatDuration, parseDuration } from "@/modules/time-tracking/time-rules";
import type { FieldValue } from "@/modules/fields/field-rules";
import {
  missingFields,
  transitionLabel,
  transitionsFrom,
} from "@/modules/workflows/workflow-rules";
import { initialStatusId, listResolutions, loadWorkflow, startingStatusId } from "@/modules/workflows/workflows";
import {
  componentDefaultAssignee,
  itemListIds,
  itemReleases,
  releaseChoices,
  releaseNames,
  writeItemList,
} from "@/modules/releases/item-releases";
import { MAX_ITEM_COMPONENTS, MAX_ITEM_VERSIONS, normalizeIdList } from "@/modules/releases/release-rules";

import {
  CONTENT_SCHEMA,
  ContentError,
  mentionedUserIds,
  parseRichText,
  readRichText,
  type RichText,
} from "./content";
import { writeHistory, type HistoryEntry } from "./history";
import {
  CHILD_PAGE,
  datesInOrder,
  formatItemKey,
  ID_LIST_FIELDS,
  isIdListField,
  mayChangeType,
  mayHaveParent,
  normalizeDueDate,
  normalizeEstimate,
  normalizeLabels,
  normalizeSummary,
  PAGE_SIZE,
  sameFieldValue,
  type EditableField,
  type ItemLevel,
  type ListSort,
} from "./item-rules";
import {
  epicChildren,
  listEpicChoices,
  progressOf,
  progressOfEpics,
  visibleItems,
} from "./hierarchy";
import { typeOrder } from "./item-types";
import {
  checkRestrictionMembers,
  writeRestriction,
  type RestrictionMembers,
} from "./restrictions";

const assignee = alias(users, "assignee");
const reporter = alias(users, "reporter");

const permissionList = (held: Set<ProjectPermission>) =>
  PROJECT_PERMISSIONS.filter((permission) => held.has(permission));

/** A search text as a `like` pattern, or null when it is too short (D7). */
function searchPattern(query: string): string | null {
  const text = query.trim();
  if ([...text].length < 2) return null;
  return `%${text.toLowerCase().replace(/[\\%_]/g, "\\$&")}%`;
}

const SORTS: Record<ListSort, SQL> = {
  key: sql`${workItems.number}`,
  type: sql`lower(${itemTypes.name})`,
  summary: sql`lower(${workItems.summary})`,
  priority: sql`${priorities.rank}`,
  assignee: sql`lower(${assignee.name})`,
  reporter: sql`lower(${reporter.name})`,
  due: sql`${workItems.dueDate}`,
  updated: sql`${workItems.updatedAt}`,
  // In workflow order (Phase 6 D18).
  status: sql`${workflowStatuses.position}`,
};

/** A project's items the reader can view, a page at a time, sorted by one column (D26). */
export async function listProjectItems(
  database: Database,
  actor: Actor | null,
  input: { projectKey: string; sort: ListSort; descending: boolean; page: number },
) {
  return withTransaction(database, async (tx) => {
    const { user, project, permissions } = await requireProjectPermission(
      tx,
      actor,
      { key: input.projectKey },
      "project.browse",
    );
    const where = and(
      eq(workItems.projectId, project.id),
      itemFilter(user.id, "project.browse", project.id),
    );
    const [{ total }] = await tx.select({ total: count() }).from(workItems).where(where);
    const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    const page = Math.min(Math.max(1, Math.trunc(input.page) || 1), pages);
    const direction = input.descending ? sql`desc` : sql`asc`;
    const rows = await tx
      .select({
        id: workItems.id,
        number: workItems.number,
        summary: workItems.summary,
        typeName: itemTypes.name,
        typeIcon: itemTypes.icon,
        priorityName: priorities.name,
        priorityRank: priorities.rank,
        assigneeName: assignee.name,
        reporterName: reporter.name,
        dueDate: workItems.dueDate,
        updatedAt: workItems.updatedAt,
        statusName: workflowStatuses.name,
        statusCategory: workflowStatuses.category,
      })
      .from(workItems)
      .innerJoin(itemTypes, eq(itemTypes.id, workItems.itemTypeId))
      .innerJoin(workflowStatuses, eq(workflowStatuses.id, workItems.statusId))
      .innerJoin(priorities, eq(priorities.id, workItems.priorityId))
      .innerJoin(reporter, eq(reporter.id, workItems.reporterUserId))
      .leftJoin(assignee, eq(assignee.id, workItems.assigneeUserId))
      .where(where)
      .orderBy(sql`${SORTS[input.sort]} ${direction} nulls last`, asc(workItems.number))
      .limit(PAGE_SIZE)
      .offset((page - 1) * PAGE_SIZE);
    return {
      project: { id: project.id, key: project.key },
      permissions: permissionList(permissions),
      total,
      page,
      pages,
      items: rows.map((row) => ({ ...row, key: formatItemKey(project.key, row.number) })),
    };
  });
}

export async function enabledTypes(tx: Transaction, projectId: string, level?: ItemLevel) {
  return tx
    .select({
      id: itemTypes.id,
      name: itemTypes.name,
      icon: itemTypes.icon,
      level: itemTypes.level,
      builtIn: itemTypes.builtIn,
    })
    .from(projectItemTypes)
    .innerJoin(itemTypes, eq(itemTypes.id, projectItemTypes.itemTypeId))
    .where(
      and(
        eq(projectItemTypes.projectId, projectId),
        level ? eq(itemTypes.level, level) : undefined,
      ),
    )
    .orderBy(...typeOrder);
}

async function priorityList(tx: Transaction, organizationId: string) {
  return tx
    .select({ id: priorities.id, name: priorities.name, rank: priorities.rank, isDefault: priorities.isDefault })
    .from(priorities)
    .where(and(eq(priorities.organizationId, organizationId), isNull(priorities.archivedAt)))
    .orderBy(asc(priorities.rank));
}

/**
 * What the create form offers: types, priorities and epics (Phase 9 D6). With a standard parent it
 * makes a subtask of it (D8); with an epic, a child of the epic.
 */
export async function getCreateItemOptions(
  database: Database,
  actor: Actor | null,
  input: { projectKey: string; parent?: ItemRef },
) {
  return withTransaction(database, async (tx) => {
    const { user, project, permissions } = await requireProjectPermission(
      tx,
      actor,
      { key: input.projectKey },
      "items.create",
    );
    let parent: { id: string; key: string; summary: string; level: "epic" | "standard" } | null = null;
    if (input.parent) {
      const found = await requireItemPermission(tx, actor, input.parent, "project.browse");
      if (found.project.id !== project.id || found.level === "subtask") {
        throw new AppError("not_found");
      }
      parent = {
        id: found.item.id,
        key: formatItemKey(project.key, found.item.number),
        summary: found.item.summary,
        level: found.level,
      };
    }
    const subtask = parent?.level === "standard";
    // With no parent, epics can be made too (6.1).
    const types = subtask
      ? await enabledTypes(tx, project.id, "subtask")
      : (await enabledTypes(tx, project.id)).filter(
          (type) => type.level === "standard" || (type.level === "epic" && !parent),
        );
    return {
      project: { id: project.id, key: project.key, estimateUnit: project.estimateUnit },
      parent,
      types,
      /** Custom fields per type, for the form to redraw when the type changes (Phase 10 D17). */
      fields: await createFormFields(tx, project.id, types.map((type) => type.id)),
      priorities: await priorityList(tx, project.organizationId),
      /** Epics a new standard item can join (D6). */
      epics: subtask ? [] : await listEpicChoices(tx, user.id, project.id),
      mayAssign: permissions.has("items.assign"),
      // Subtasks follow their parent's restriction (D21).
      mayRestrict: permissions.has("items.edit") && !subtask,
      // Files and pasted images, uploaded before the item exists (Phase 11 D18).
      mayAttach: permissions.has("items.attach"),
      maxUploadMegabytes: await maxUploadMegabytes(tx, project.organizationId),
      /** Components and versions to choose from (Phase 15 D19); subtasks take no versions (D11). */
      releases: await releaseChoices(tx, project.id),
      choosesVersions: !subtask,
    };
  });
}

export type CreateItemInput = {
  projectId: string;
  itemTypeId: string;
  summary: string;
  description: unknown;
  priorityId: string;
  assigneeUserId: string | null;
  labels: string[];
  dueDate: string | null;
  /** Phase 9 C1. Left out, none. */
  startDate?: string | null;
  /** A subtask's standard item, or a standard item's epic (Phase 9 D1). */
  parentId: string | null;
  restriction: RestrictionMembers | null;
  /** In the project's unit (Phase 8 D14). */
  estimate?: number | string | null;
  /** A points project's original estimate, typed as a duration such as `2h 30m` (Phase 12 C2, D18). */
  originalEstimate?: string | null;
  /** Custom field values by field ID (Phase 10 D14, D17). Left out, none; required ones must be given. */
  fields?: Record<string, unknown>;
  /** A planned or active sprint to start in, from the backlog (Phase 8 D13). Needs "edit items". */
  sprintId?: string | null;
  /** The creator's pending uploads from the create form, attached to the new item (Phase 11 D18). */
  attachmentIds?: string[];
  /** Phase 15 D4, D10, D19. Left out, none. Subtasks take no versions (D11). */
  components?: string[];
  fixVersions?: string[];
  affectsVersions?: string[];
  /**
   * A status other than the initial one to start in, for an import (Phase 19 D12). It must be one of
   * the project's workflow statuses that the workflow lets an item reach straight from the initial
   * status with nothing required; the import checks this and the create command repeats it.
   */
  startStatusId?: string;
  /** An import's items send no assignment or mention notices (Phase 19 D15). */
  quiet?: boolean;
  requestKey: string;
};

function parseDescription(value: unknown): RichText | null {
  if (value === null || value === undefined) return null;
  try {
    return parseRichText(value);
  } catch (error) {
    if (error instanceof ContentError) throw new AppError("validation_failed", { cause: error });
    throw error;
  }
}

/** Whether a person may be the assignee: active, can be assigned and can see the item (D6). */
async function assertAssignable(tx: Transaction, itemId: string, userId: string): Promise<void> {
  const [person] = await tx
    .select({ id: users.id })
    .from(users)
    .where(
      and(
        eq(users.id, userId),
        eq(users.status, "active"),
        holdsOnItem(sql`${users.id}`, itemId, "items.be-assigned"),
      ),
    )
    .for("share");
  if (!person) throw new AppError("validation_failed");
}

async function replaceLabels(tx: Transaction, itemId: string, labels: string[]): Promise<void> {
  await tx.delete(workItemLabels).where(eq(workItemLabels.itemId, itemId));
  if (labels.length > 0) {
    await tx.insert(workItemLabels).values(labels.map((label) => ({ itemId, label })));
  }
}

/**
 * Creates an item, or a subtask with a parent (2.1 to 2.5). Retried requests with the same key make
 * one item (D16). The number comes from the project's counter, so two at once get different ones.
 */
export async function createItem(
  database: Database,
  actor: Actor | null,
  input: CreateItemInput,
): Promise<{ itemId: string; key: string }> {
  return withTransaction(database, (tx) => createItemIn(tx, actor, input));
}

/** `createItem` in the caller's transaction, so cloning makes an item and its subtasks together. */
export async function createItemIn(
  tx: Transaction,
  actor: Actor | null,
  input: CreateItemInput,
): Promise<{ itemId: string; key: string }> {
  {
    const user = await requireUser(tx, actor);
    const { requestKey, ...request } = input;
    const sprintId = input.sprintId ?? null;
    // Before any row lock, as every user of the project's ranks takes it (Phase 7 D16).
    await lockRanks(tx, input.projectId, "shared");

    let authorized: Awaited<ReturnType<typeof requireProjectPermission>> | undefined;
    let parent: Awaited<ReturnType<typeof requireItemPermission>> | undefined;
    const { itemId } = await runIdempotent(tx, {
      organizationId: user.organizationId,
      actorUserId: user.id,
      operation: "items.create",
      key: requestKey,
      input: request as unknown as JsonValue,
      authorize: async () => {
        authorized = await requireProjectPermission(
          tx,
          actor,
          { id: input.projectId },
          "items.create",
        );
        const may = authorized.permissions;
        if (input.assigneeUserId && !may.has("items.assign")) throw new AppError("forbidden");
        if (input.restriction && !may.has("items.edit")) throw new AppError("forbidden");
        if (sprintId && !may.has("items.edit")) throw new AppError("forbidden");
        if ((input.attachmentIds?.length ?? 0) > 0 && !may.has("items.attach")) {
          throw new AppError("forbidden");
        }
        // A subtask's item or a new item's epic: one the person can view (Phase 9 D3). With "create
        // items" on the project, that is "create items" on a subtask's parent, as before.
        if (input.parentId) {
          parent = await requireItemPermission(tx, actor, { id: input.parentId }, "project.browse", {
            lock: true,
          });
        }
      },
      execute: async () => {
        // Checked after authorizing, so a refusal never reveals which input was wrong.
        const summary = normalizeSummary(input.summary);
        const labels = normalizeLabels(input.labels);
        const dueDate = input.dueDate === null ? null : normalizeDueDate(input.dueDate);
        const startInput = input.startDate ?? null;
        const startDate = startInput === null ? null : normalizeDueDate(startInput);
        const description = parseDescription(input.description);
        const estimate = normalizeEstimate(input.estimate ?? null);
        const originalInput = input.originalEstimate ?? null;
        const originalEstimateMinutes =
          originalInput === null || typeof originalInput !== "string" ? null : parseDuration(originalInput);
        if (
          !summary ||
          !labels ||
          (input.dueDate !== null && !dueDate) ||
          (startInput !== null && !startDate) ||
          !datesInOrder(startDate, dueDate) ||
          estimate === undefined ||
          (originalInput !== null && originalEstimateMinutes === null)
        ) {
          throw new AppError("validation_failed");
        }
        const { project } = authorized!;
        // An hours project's original estimate is its estimate (C2).
        if (originalEstimateMinutes !== null && project.estimateUnit !== "points") {
          throw new AppError("validation_failed");
        }
        // The sprint before the project row, in the order completing a sprint takes them (D6).
        if (sprintId) {
          if (project.template !== "scrum") throw new AppError("validation_failed");
          await lockSprintForPlanning(tx, project.id, sprintId, 1);
        }
        const [type] = await enabledTypes(tx, project.id).then((types) =>
          types.filter((candidate) => candidate.id === input.itemTypeId),
        );
        const parentInfo = parent
          ? { level: parent.level, projectId: parent.project.id }
          : null;
        if (!type || !mayHaveParent(type.level, parentInfo, project.id)) {
          throw new AppError("validation_failed");
        }
        // Only standard items go into sprints; subtasks follow their parent (Phase 8 D2).
        if (sprintId && type.level !== "standard") throw new AppError("validation_failed");
        // Subtasks follow their parent's restriction; an epic's children don't (Phase 9 C4).
        if (input.restriction && type.level === "subtask") throw new AppError("validation_failed");
        const [priority] = await tx
          .select({ id: priorities.id })
          .from(priorities)
          .where(
            and(
              eq(priorities.id, input.priorityId),
              eq(priorities.organizationId, project.organizationId),
              isNull(priorities.archivedAt),
            ),
          );
        if (!priority) throw new AppError("validation_failed");

        const [{ number }] = await tx
          .update(projects)
          .set({ itemCounter: sql`${projects.itemCounter} + 1` })
          .where(eq(projects.id, project.id))
          .returning({ number: projects.itemCounter });
        // At the bottom (Phase 7 D15). A move can take the same key at the same moment; then try
        // again after it.
        const values = {
          organizationId: project.organizationId,
          projectId: project.id,
          number,
          itemTypeId: type.id,
          summary,
          description,
          descriptionSchema: description ? CONTENT_SCHEMA : null,
          priorityId: priority.id,
          reporterUserId: user.id,
          parentId: parent?.item.id ?? null,
          startDate,
          dueDate,
          estimate,
          originalEstimateMinutes,
          sprintId,
          // New items start in the workflow's initial status (Phase 6 D5).
          statusId: input.startStatusId
            ? await startingStatusId(tx, project.id, input.startStatusId)
            : await initialStatusId(tx, project.id),
        };
        let item: ItemRow | undefined;
        for (let attempt = 0; attempt < 5 && !item; attempt += 1) {
          [item] = await tx
            .insert(workItems)
            .values({ ...values, rank: await rankForNewItem(tx, project.id) })
            .onConflictDoNothing()
            .returning();
        }
        if (!item) throw new AppError("conflict");
        await replaceLabels(tx, item.id, labels);
        if (input.restriction) {
          const members = await checkRestrictionMembers(tx, project, user.id, input.restriction);
          await writeRestriction(tx, item, user.id, members);
        }
        // Images show only this item's attachments (Phase 11 D17, D18), after the restriction, so
        // copying another item's image is decided by who can see this one.
        const created = item;
        const settle = async <T extends RichText | null>(doc: T) =>
          (await settleItemImages(tx, created, user.id, doc)).doc;
        if (description) {
          const settled = await settle(description);
          if (settled !== description) {
            await tx
              .update(workItems)
              .set({ description: settled, descriptionSchema: settled ? CONTENT_SCHEMA : null })
              .where(eq(workItems.id, item.id));
          }
        }
        // After the restriction, so people chosen in fields must be able to see the item (Phase 10 D8).
        await writeNewItemFields(tx, item, input.fields ?? {}, settle);
        await attachPendingUploads(tx, item, user.id, input.attachmentIds ?? []);
        // Components and versions (Phase 15 D19), of this project; versions not for subtasks (D11).
        const lists = {
          components: await writeItemList(tx, item, type.level, "components", input.components ?? [], []),
          fixVersions: await writeItemList(tx, item, type.level, "fixVersions", input.fixVersions ?? [], []),
          affectsVersions: await writeItemList(tx, item, type.level, "affectsVersions", input.affectsVersions ?? [], []),
        };
        // After the restriction, so the assignee must be able to see the item (D6). With none
        // chosen, its components' default assignee (1.5, Phase 15 D3).
        if (input.assigneeUserId) await assertAssignable(tx, item.id, input.assigneeUserId);
        const assigneeUserId =
          input.assigneeUserId ?? (await componentDefaultAssignee(tx, item.id, lists.components));
        if (assigneeUserId) {
          await tx
            .update(workItems)
            .set({ assigneeUserId })
            .where(eq(workItems.id, item.id));
        }
        // The reporter and assignee watch it (11.1, Phase 13 D2).
        await autoWatch(tx, item, [user.id, assigneeUserId]);
        // People mentioned in its text, as stored (Phase 13 D8).
        const longText = await tx
          .select({ value: workItemFieldValues.richValue })
          .from(workItemFieldValues)
          .where(and(eq(workItemFieldValues.itemId, item.id), eq(workItemFieldValues.fieldType, "long-text")));
        const mentioned = [description, ...longText.map((row) => row.value)].flatMap((doc) =>
          newlyMentioned(null, isDocument(doc) ? doc : null),
        );
        // A sprint and estimate from the start are recorded too, so reports can rebuild scope (C4).
        await writeHistory(tx, item, user.id, [
          { field: "created", from: null, to: null },
          ...(input.restriction ? [{ field: "restriction" as const, from: false, to: true }] : []),
          ...(sprintId ? [{ field: "sprint" as const, from: null, to: sprintId }] : []),
          ...(estimate !== null ? [{ field: "estimate" as const, from: null, to: estimate }] : []),
          ...(originalEstimateMinutes !== null
            ? [{ field: "original-estimate" as const, from: null, to: originalEstimateMinutes }]
            : []),
          // An epic from the start, so its history says when the item joined (Phase 9 D12).
          ...(parent && type.level === "standard"
            ? [{ field: "parent" as const, from: null, to: parent.item.id }]
            : []),
          // Components and versions from the start, so a version's scope can be rebuilt (Phase 15).
          ...ID_LIST_FIELDS.flatMap((field) =>
            lists[field].length > 0 ? [{ field, from: [] as string[], to: lists[field] }] : [],
          ),
        ], input.quiet ? { assigned: null, mentioned: [] } : { assigned: assigneeUserId ?? null, mentioned });
        await announceItemChange(tx, {
          projectId: project.id,
          itemId: item.id,
          parentId: item.parentId,
          change: "created",
        });
        return { itemId: item.id };
      },
    });
    const [created] = await tx
      .select({ number: workItems.number, key: projects.key })
      .from(workItems)
      .innerJoin(projects, eq(projects.id, workItems.projectId))
      .where(eq(workItems.id, itemId));
    return { itemId, key: formatItemKey(created.key, created.number) };
  }
}

async function namesOf(tx: Transaction, organizationId: string, ids: string[]) {
  if (ids.length === 0) return {};
  const rows = await tx
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(and(inArray(users.id, ids), eq(users.organizationId, organizationId)));
  return Object.fromEntries(rows.map((row) => [row.id, row.name])) as Record<string, string>;
}

/**
 * An item, for anyone who can view it (D4). Missing, hidden and restricted are all not found. An
 * epic comes with its first `children` visible children and its progress (Phase 9 D5, D6).
 */
export async function getItem(
  database: Database,
  actor: Actor | null,
  ref: ItemRef,
  options: { children?: number } = {},
) {
  return withTransaction(database, async (tx) => {
    const { user, item, project, level, permissions } = await requireItemPermission(
      tx,
      actor,
      ref,
      "project.browse",
    );
    const [row] = await tx
      .select({
        typeId: itemTypes.id,
        typeName: itemTypes.name,
        typeIcon: itemTypes.icon,
        priorityId: priorities.id,
        priorityName: priorities.name,
        priorityRank: priorities.rank,
        reporterName: reporter.name,
        assigneeName: assignee.name,
        resolutionName: resolutions.name,
        builtIn: itemTypes.builtIn,
      })
      .from(workItems)
      .innerJoin(itemTypes, eq(itemTypes.id, workItems.itemTypeId))
      .innerJoin(priorities, eq(priorities.id, workItems.priorityId))
      .innerJoin(reporter, eq(reporter.id, workItems.reporterUserId))
      .leftJoin(assignee, eq(assignee.id, workItems.assigneeUserId))
      .leftJoin(resolutions, eq(resolutions.id, workItems.resolutionId))
      .where(eq(workItems.id, item.id));
    const labels = (
      await tx
        .select({ label: workItemLabels.label })
        .from(workItemLabels)
        .where(eq(workItemLabels.itemId, item.id))
        .orderBy(asc(sql`lower(${workItemLabels.label})`))
    ).map((label) => label.label);
    const description = readRichText(item.descriptionSchema, item.description);
    const visible = itemFilter(user.id, "project.browse", project.id);
    const [parent] = item.parentId
      ? await tx
          .select({ id: workItems.id, number: workItems.number, summary: workItems.summary })
          .from(workItems)
          .where(and(eq(workItems.id, item.parentId), visible))
      : [];
    // A standard item's subtasks; an epic can still hold ones made before Phase 9 (D2).
    const subtasks =
      level !== "subtask"
        ? await tx
            .select({
              id: workItems.id,
              number: workItems.number,
              summary: workItems.summary,
              typeName: itemTypes.name,
              typeIcon: itemTypes.icon,
              assigneeName: assignee.name,
              statusName: workflowStatuses.name,
              statusCategory: workflowStatuses.category,
            })
            .from(workItems)
            .innerJoin(itemTypes, eq(itemTypes.id, workItems.itemTypeId))
            .innerJoin(workflowStatuses, eq(workflowStatuses.id, workItems.statusId))
            .leftJoin(assignee, eq(assignee.id, workItems.assigneeUserId))
            .where(and(eq(workItems.parentId, item.id), eq(itemTypes.level, "subtask"), visible))
            .orderBy(asc(workItems.number))
        : [];
    // The epic: a standard item's parent, or a subtask's parent's, when the reader can view it (C3).
    const epicId =
      level === "standard"
        ? item.parentId
        : level === "subtask"
          ? ((
              await tx
                .select({ parentId: workItems.parentId })
                .from(workItems)
                .where(eq(workItems.id, item.parentId!))
            )[0]?.parentId ?? null)
          : null;
    const epicShown = epicId ? (await visibleItems(tx, user.id, [epicId])).get(epicId) : undefined;
    const childLimit = Math.min(Math.max(options.children ?? CHILD_PAGE, CHILD_PAGE), 1000);
    const children = level === "epic" ? await epicChildren(tx, user.id, project.id, item.id, childLimit) : null;
    const childNames = children
      ? await namesOf(
          tx,
          item.organizationId,
          children.rows.flatMap((child) => (child.assigneeUserId ? [child.assigneeUserId] : [])),
        )
      : {};
    const ownerId = level === "subtask" ? item.parentId! : item.id;
    const [restriction] = await tx
      .select({ setByUserId: workItemRestrictions.setByUserId })
      .from(workItemRestrictions)
      .where(eq(workItemRestrictions.itemId, ownerId));
    const mayEdit = permissions.has("items.edit");
    const workflow = await statusAndMoves(tx, item, labels, permissions);
    // A subtask shows its parent's sprint (5.1, Phase 8 D2). Its name is visible to every browser.
    const sprintOwnerId = level === "subtask" ? item.parentId! : item.id;
    const [sprint] = await tx
      .select({ id: sprints.id, name: sprints.name, state: sprints.state })
      .from(workItems)
      .innerJoin(sprints, eq(sprints.id, workItems.sprintId))
      .where(eq(workItems.id, sprintOwnerId));
    const plansSprint = project.template === "scrum" && level === "standard";
    // C6: the person who set the restriction answers requests for it, if they can still edit.
    const answersRequests = mayEdit && restriction?.setByUserId === user.id && level === "standard";
    // Custom fields active on the item's type, with their values (Phase 10 D11, D17).
    const custom = await itemFieldsView(tx, item);
    const richValues = custom.fields.flatMap((field) =>
      field.type === "long-text" && field.value ? [field.value as RichText] : [],
    );
    const photos = await photosOf(tx, [item.reporterUserId, ...(item.assigneeUserId ? [item.assigneeUserId] : [])]);
    return {
      id: item.id,
      key: formatItemKey(project.key, item.number),
      version: item.version,
      project: {
        id: project.id,
        key: project.key,
        name: project.name,
        color: project.color,
        template: project.template,
        archived: project.archivedAt !== null,
      },
      level,
      summary: item.summary,
      description,
      mentionNames: await namesOf(tx, item.organizationId, [
        ...new Set([description, ...richValues].flatMap((doc) => mentionedUserIds(doc))),
      ]),
      customFields: custom,
      type: { id: row.typeId, name: row.typeName, icon: row.typeIcon },
      priority: { id: row.priorityId, name: row.priorityName, rank: row.priorityRank },
      assignee: item.assigneeUserId
        ? { id: item.assigneeUserId, name: row.assigneeName ?? "", photo: photos[item.assigneeUserId] ?? null }
        : null,
      reporter: { id: item.reporterUserId, name: row.reporterName, photo: photos[item.reporterUserId] ?? null },
      labels,
      startDate: item.startDate,
      dueDate: item.dueDate,
      estimate: item.estimate,
      estimateUnit: project.estimateUnit,
      sprint: sprint ?? null,
      /** Whether the item has a sprint of its own to choose (Phase 8 D19). */
      plansSprint,
      sprints:
        plansSprint && mayEdit
          ? (await plannableSprints(tx, project.id)).map(({ id, name, state }) => ({ id, name, state }))
          : [],
      status: workflow.status,
      resolution: item.resolutionId ? { id: item.resolutionId, name: row.resolutionName ?? "" } : null,
      moves: workflow.moves,
      resolutions: workflow.moves.some((move) => move.category === "done")
        ? await listResolutions(tx, item.organizationId)
        : [],
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
      parent: parent ? { ...parent, key: formatItemKey(project.key, parent.number) } : null,
      subtasks: subtasks.map((subtask) => ({
        ...subtask,
        key: formatItemKey(project.key, subtask.number),
      })),
      epic: epicId && epicShown ? { id: epicId, ...epicShown } : null,
      /** Epics a standard item can join, for people who can edit it (D3). */
      epics: level === "standard" && mayEdit ? await listEpicChoices(tx, user.id, project.id) : [],
      children: children
        ? {
            total: children.total,
            limit: childLimit,
            progress: progressOf(await progressOfEpics(tx, user.id, project.id, [item.id]), item.id),
            rows: children.rows.map(({ assigneeUserId, ...child }) => ({
              ...child,
              key: formatItemKey(project.key, child.number),
              assigneeName: assigneeUserId ? (childNames[assigneeUserId] ?? "") : null,
            })),
          }
        : null,
      restricted: Boolean(restriction),
      permissions: permissionList(permissions),
      types: mayEdit ? await enabledTypes(tx, project.id, level) : [],
      priorities: mayEdit ? await priorityList(tx, project.organizationId) : [],
      accessRequests: answersRequests ? await openRequests(tx, item.id) : [],
      // Phase 11 D12, D16: everyone who can view the item sees its attachments.
      attachments: (await listItemAttachments(tx, item.id)).map((attachment) => ({
        ...attachment,
        mayRemove: mayRemoveAttachment(permissions, user.id, attachment.uploadedBy.id),
      })),
      maxUploadMegabytes: await maxUploadMegabytes(tx, item.organizationId),
      /** Comments' text that shows images, so removing one warns first (Phase 12, Phase 11 D23). */
      commentImages: await commentImageBodies(tx, item.id),
      /** Original estimate, time spent and remaining (9.5, Phase 12 D19). */
      time: await itemTime(tx, item, project.estimateUnit, permissions),
      /** Components and versions; a subtask's versions are its parent's (Phase 15 D11, D19). */
      releases: await itemReleases(tx, item, level),
      releaseChoices: mayEdit ? await releaseChoices(tx, project.id) : { components: [], versions: [] },
    };
  });
}

/**
 * An item's status, and the moves its workflow offers this reader (Phase 6 D18): one per target,
 * none without "transition items", and none whose extra permission they lack. A move needing empty
 * fields is listed with them, so the screen can say why it isn't available yet.
 */
async function statusAndMoves(
  tx: Transaction,
  item: ItemRow,
  labels: string[],
  permissions: Set<ProjectPermission>,
) {
  const { statuses, transitions } = await loadWorkflow(tx, item.projectId);
  const byId = new Map(statuses.map((status) => [status.id, status]));
  const current = byId.get(item.statusId)!;
  const values = {
    assigneeUserId: item.assigneeUserId,
    dueDate: item.dueDate,
    labels,
    hasDescription: item.description !== null,
  };
  const moves = permissions.has("items.transition")
    ? transitionsFrom(transitions, item.statusId)
        .filter((t) => !byId.get(t.toStatusId)!.removed)
        .filter((t) => !t.permission || permissions.has(t.permission))
        .map((t) => {
          const to = byId.get(t.toStatusId)!;
          return {
            toStatusId: to.id,
            name: to.name,
            category: to.category,
            position: to.position,
            label: transitionLabel(t.name, to.name),
            missing: missingFields(t.requiredFields, values),
          };
        })
        .sort((a, b) => a.position - b.position)
    : [];
  return {
    status: {
      id: current.id,
      name: current.name,
      category: current.category,
      removed: current.removed,
    },
    moves,
  };
}

/** Open requests for an item from people who still can't see it (D25). */
async function openRequests(tx: Transaction, itemId: string) {
  return tx
    .select({
      id: itemAccessRequests.id,
      requesterName: users.name,
      note: itemAccessRequests.note,
      createdAt: itemAccessRequests.createdAt,
    })
    .from(itemAccessRequests)
    .innerJoin(users, eq(users.id, itemAccessRequests.requesterUserId))
    .where(
      and(
        eq(itemAccessRequests.itemId, itemId),
        eq(itemAccessRequests.state, "open"),
        eq(users.status, "active"),
        sql`not ${holdsOnItem(sql`${users.id}`, itemId, "project.browse")}`,
      ),
    )
    .orderBy(asc(itemAccessRequests.createdAt));
}

type HistoryValue = string | string[] | boolean | RichText | null;

/** What a `link` history row holds, from its item's side (Phase 9 D12). IDs only. */
export type LinkHistoryValue = { linkTypeId: string; itemId: string; outward: boolean };

/** What a `custom-field` history row holds (Phase 10 D10): the field's ID and the stored value. */
export type CustomHistoryValue = { fieldId: string; value: FieldValue };

/** An item's history, newest first, for anyone who can view it (9.3, D20). */
export async function listItemHistory(database: Database, actor: Actor | null, itemId: string) {
  return withTransaction(database, async (tx) => {
    const { user, item } = await requireItemPermission(tx, actor, { id: itemId }, "project.browse");
    const rows = await tx
      .select({
        id: workItemHistory.id,
        changeId: workItemHistory.changeId,
        field: workItemHistory.field,
        from: workItemHistory.fromValue,
        to: workItemHistory.toValue,
        occurredAt: workItemHistory.occurredAt,
        actorName: users.name,
      })
      .from(workItemHistory)
      .innerJoin(users, eq(users.id, workItemHistory.actorUserId))
      .where(eq(workItemHistory.itemId, item.id))
      .orderBy(desc(workItemHistory.occurredAt), desc(workItemHistory.id))
      .limit(500);

    // People, types and priorities are stored as IDs and shown by their current names.
    const idsOf = (field: string) =>
      rows
        .filter((row) => row.field === field)
        .flatMap((row) => [row.from, row.to])
        .filter((value): value is string => typeof value === "string");
    const people = await namesOf(tx, item.organizationId, idsOf("assignee"));
    const typeIds = idsOf("type");
    const typeNames = typeIds.length
      ? Object.fromEntries(
          (
            await tx
              .select({ id: itemTypes.id, name: itemTypes.name })
              .from(itemTypes)
              .where(inArray(itemTypes.id, typeIds))
          ).map((type) => [type.id, type.name]),
        )
      : {};
    const priorityIds = idsOf("priority");
    const priorityNames = priorityIds.length
      ? Object.fromEntries(
          (
            await tx
              .select({ id: priorities.id, name: priorities.name })
              .from(priorities)
              .where(inArray(priorities.id, priorityIds))
          ).map((priority) => [priority.id, priority.name]),
        )
      : {};
    const statusIds = [...idsOf("status"), ...idsOf("status-moved")];
    const statusNames = statusIds.length
      ? Object.fromEntries(
          (
            await tx
              .select({ id: workflowStatuses.id, name: workflowStatuses.name })
              .from(workflowStatuses)
              .where(inArray(workflowStatuses.id, statusIds))
          ).map((status) => [status.id, status.name]),
        )
      : {};
    const resolutionIds = idsOf("resolution");
    const resolutionNames = resolutionIds.length
      ? Object.fromEntries(
          (
            await tx
              .select({ id: resolutions.id, name: resolutions.name })
              .from(resolutions)
              .where(inArray(resolutions.id, resolutionIds))
          ).map((resolution) => [resolution.id, resolution.name]),
        )
      : {};
    const sprintIds = idsOf("sprint");
    // Deleted sprints keep their names for this (Phase 8 D7).
    const sprintNames = sprintIds.length
      ? Object.fromEntries(
          (
            await tx
              .select({ id: sprints.id, name: sprints.name })
              .from(sprints)
              .where(inArray(sprints.id, sprintIds))
          ).map((sprint) => [sprint.id, sprint.name]),
        )
      : {};
    // Epics and links name other items, shown by key only when the reader can view them. A row
    // naming one they can't is left out, never shown as hidden (Phase 9 C3, D12).
    const linkValues = rows
      .filter((row) => row.field === "link")
      .flatMap((row) => [row.from, row.to])
      .filter((value): value is LinkHistoryValue => typeof value === "object" && value !== null);
    const shownItems = await visibleItems(tx, user.id, [
      ...idsOf("parent"),
      ...linkValues.map((value) => value.itemId),
    ]);
    const linkTypeIds = [...new Set(linkValues.map((value) => value.linkTypeId))];
    const phrases = new Map(
      linkTypeIds.length === 0
        ? []
        : (
            await tx
              .select({ id: linkTypes.id, outward: linkTypes.outward, inward: linkTypes.inward })
              .from(linkTypes)
              .where(inArray(linkTypes.id, linkTypeIds))
          ).map((type) => [type.id, type]),
    );
    const hidesItem = (row: (typeof rows)[number]) => {
      if (row.field === "parent") {
        return [row.from, row.to].some((value) => typeof value === "string" && !shownItems.has(value));
      }
      if (row.field === "link") {
        return [row.from, row.to].some(
          (value) => value !== null && !shownItems.has((value as LinkHistoryValue).itemId),
        );
      }
      return false;
    };
    // Custom fields by their current names, options and people by theirs (Phase 10 D10).
    const customRows = rows.filter((row) => row.field === "custom-field");
    const customValues = customRows
      .flatMap((row) => [row.from, row.to])
      .filter((value): value is CustomHistoryValue => typeof value === "object" && value !== null);
    const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const custom = await historyNames(
      tx,
      customValues.map((value) => value.fieldId),
      customValues.flatMap((value) =>
        (Array.isArray(value.value) ? value.value : [value.value]).filter(
          (id): id is string => typeof id === "string" && UUID.test(id),
        ),
      ),
    );
    const showCustom = (value: unknown): HistoryValue => {
      if (value === null || value === undefined) return null;
      const { fieldId, value: stored } = value as CustomHistoryValue;
      const type = custom.fields.get(fieldId)?.type;
      if (stored === null) return type === "checkbox" ? "No" : null;
      switch (type) {
        case "checkbox":
          return "Yes";
        case "single-choice":
        case "multiple-choice":
          return (Array.isArray(stored) ? stored : [stored as string]).map((id) => custom.options[id] ?? "");
        case "person":
        case "people":
          return (Array.isArray(stored) ? stored : [stored as string]).map((id) => custom.people[id] ?? "");
        default:
          return stored as HistoryValue;
      }
    };
    // Attachments by name, "(removed)" once removed (Phase 11 D15).
    const files = await attachmentNames(tx, item.id, idsOf("attachment"));
    // Components and versions by their current names, "(deleted)" once deleted (Phase 15 D13).
    const listIds = rows
      .filter((row) => isIdListField(row.field))
      .flatMap((row) => [row.from, row.to])
      .flatMap((value) => (Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : []));
    const listNames = await releaseNames(tx, listIds);
    const show = (field: string, value: unknown): HistoryValue => {
      if (field === "custom-field") return showCustom(value);
      if (value === null || value === undefined) return null;
      if (isIdListField(field)) {
        return (Array.isArray(value) ? value : []).map((id) => {
          const named = listNames.get(id as string);
          return named ? `${named.name}${named.deleted ? " (deleted)" : ""}` : "";
        });
      }
      if (field === "attachment") {
        const file = files[value as string];
        return file ? `${file.name}${file.removed ? " (removed)" : ""}` : "";
      }
      if (field === "parent") return shownItems.get(value as string)?.key ?? "";
      if (field === "link") {
        const link = value as LinkHistoryValue;
        const type = phrases.get(link.linkTypeId);
        const phrase = type ? (link.outward ? type.outward : type.inward) : "";
        return `${phrase} ${shownItems.get(link.itemId)?.key ?? ""}`.trim();
      }
      if (field === "sprint") return sprintNames[value as string] ?? "";
      if (field === "estimate") return String(value);
      // Minutes, as people read them (Phase 12 D11).
      if (field === "time-remaining" || field === "original-estimate") return formatDuration(value as number);
      if (field === "status" || field === "status-moved") return statusNames[value as string] ?? "";
      if (field === "resolution") return resolutionNames[value as string] ?? "";
      if (field === "assignee") return people[value as string] ?? "";
      if (field === "type") return typeNames[value as string] ?? "";
      if (field === "priority") return priorityNames[value as string] ?? "";
      return value as HistoryValue;
    };
    return rows
      .filter((row) => !hidesItem(row))
      .map((row) => {
        const fieldId =
          row.field === "custom-field" ? ((row.to ?? row.from) as CustomHistoryValue | null)?.fieldId : undefined;
        const definition = fieldId ? custom.fields.get(fieldId) : undefined;
        return {
          ...row,
          from: show(row.field, row.from),
          to: show(row.field, row.to),
          /** A custom field row's field, by its current name (Phase 10 D10). */
          customField: definition ? { name: definition.name, type: definition.type } : null,
        };
      });
  });
}

const FIELD_PERMISSION: Record<EditableField, ProjectPermission> = {
  summary: "items.edit",
  description: "items.edit",
  type: "items.edit",
  priority: "items.edit",
  assignee: "items.assign",
  labels: "items.edit",
  startDate: "items.edit",
  dueDate: "items.edit",
  estimate: "items.edit",
  components: "items.edit",
  fixVersions: "items.edit",
  affectsVersions: "items.edit",
};

async function currentValue(tx: Transaction, item: ItemRow, field: EditableField): Promise<unknown> {
  switch (field) {
    case "summary":
      return item.summary;
    case "description":
      return readRichText(item.descriptionSchema, item.description);
    case "type":
      return item.itemTypeId;
    case "priority":
      return item.priorityId;
    case "assignee":
      return item.assigneeUserId;
    case "startDate":
      return item.startDate;
    case "dueDate":
      return item.dueDate;
    case "estimate":
      return item.estimate;
    case "components":
    case "fixVersions":
    case "affectsVersions":
      return itemListIds(tx, item.id, field);
    case "labels":
      return (
        await tx
          .select({ label: workItemLabels.label })
          .from(workItemLabels)
          .where(eq(workItemLabels.itemId, item.id))
          .orderBy(asc(sql`lower(${workItemLabels.label})`))
      ).map((row) => row.label);
  }
}

/** `imagesLeftOut`: images of items the person can't see, left out of saved text (Phase 11 D17). */
export type FieldSaveResult =
  | { outcome: "saved"; imagesLeftOut?: number }
  | { outcome: "conflict"; current: unknown };

/**
 * Saves one field. The browser sends the value it last showed; if someone else has changed the
 * field since, nothing is saved and the current value comes back (2.9, D15). Saves to different
 * fields don't conflict.
 */
export async function updateItemField(
  database: Database,
  actor: Actor | null,
  input: { itemId: string; field: EditableField; shown: unknown; value: unknown },
): Promise<FieldSaveResult> {
  return withTransaction(database, async (tx) => {
    const authorized = await requireItemPermission(
      tx,
      actor,
      { id: input.itemId },
      FIELD_PERMISSION[input.field],
      { lock: true },
    );
    const { user, item, project } = authorized;
    const current = await currentValue(tx, item, input.field);
    if (!sameFieldValue(input.field, input.shown, current)) {
      return { outcome: "conflict", current };
    }
    const { entry, imagesLeftOut } = await changeItemField(tx, authorized, input.field, input.value, current);
    if (entry) {
      await writeHistory(tx, item, user.id, [entry]);
      await announceItemChange(tx, {
        projectId: project.id,
        itemId: item.id,
        parentId: item.parentId,
        change: "updated",
      });
    }
    return { outcome: "saved", ...(imagesLeftOut > 0 && { imagesLeftOut }) };
  });
}

/** The permission each editable field needs (D15), for bulk edit too (Phase 14 D27). */
export function fieldPermission(field: EditableField): ProjectPermission {
  return FIELD_PERMISSION[field];
}

/** An editable field's current value, as the item screen shows it. */
export async function currentFieldValue(tx: Transaction, item: ItemRow, field: EditableField): Promise<unknown> {
  return currentValue(tx, item, field);
}

/**
 * Checks and writes one field of an item locked and authorized with the field's permission, as a
 * save on the item screen does, and returns its history entry, or null when nothing changed. The
 * caller writes history and announces the change. Bulk edit uses it too (Phase 14 D27).
 */
export async function changeItemField(
  tx: Transaction,
  authorized: AuthorizedItem,
  field: EditableField,
  value: unknown,
  current: unknown,
): Promise<{ entry: HistoryEntry | null; imagesLeftOut: number }> {
  const { user, item, project, level, permissions } = authorized;
  const input = { field, value };
  {
    const invalid = () => new AppError("validation_failed");
    const value = input.value;
    const changes: Partial<typeof workItems.$inferInsert> = {};
    let next: unknown;
    let imagesLeftOut = 0;
    switch (input.field) {
      case "summary": {
        next = typeof value === "string" ? normalizeSummary(value) : null;
        if (!next) throw invalid();
        changes.summary = next as string;
        break;
      }
      case "description": {
        // Images show only this item's attachments (Phase 11 D17).
        const settled = await settleImages(tx, { item, userId: user.id, permissions }, parseDescription(value));
        next = settled.doc;
        imagesLeftOut = settled.leftOut;
        changes.description = next;
        changes.descriptionSchema = next ? CONTENT_SCHEMA : null;
        break;
      }
      case "type": {
        const [type] = (await enabledTypes(tx, project.id)).filter((t) => t.id === value);
        // Within a level only, so a story never becomes an epic (Phase 9 C2).
        if (!type || !mayChangeType(level, type.level)) throw invalid();
        next = type.id;
        changes.itemTypeId = type.id;
        break;
      }
      case "priority": {
        const [priority] = (await priorityList(tx, project.organizationId)).filter(
          (p) => p.id === value,
        );
        if (!priority) throw invalid();
        next = priority.id;
        changes.priorityId = priority.id;
        break;
      }
      case "assignee": {
        if (value !== null && typeof value !== "string") throw invalid();
        if (value) await assertAssignable(tx, item.id, value);
        // The new assignee watches it (11.1, Phase 13 D2).
        if (value && value !== current) await autoWatch(tx, item, [value]);
        next = value;
        changes.assigneeUserId = value;
        break;
      }
      case "startDate":
      case "dueDate": {
        if (value !== null && typeof value !== "string") throw invalid();
        next = value === null ? null : normalizeDueDate(value);
        if (value !== null && !next) throw invalid();
        // The start stays on or before the due date (Phase 9 C1, D20).
        const day = next as string | null;
        const inOrder =
          input.field === "startDate" ? datesInOrder(day, item.dueDate) : datesInOrder(item.startDate, day);
        if (!inOrder) throw invalid();
        if (input.field === "startDate") changes.startDate = day;
        else changes.dueDate = day;
        break;
      }
      case "labels": {
        next = Array.isArray(value) ? normalizeLabels(value.map(String)) : null;
        if (!next) throw invalid();
        break;
      }
      case "estimate": {
        next = normalizeEstimate(value);
        if (next === undefined) throw invalid();
        changes.estimate = next as number | null;
        break;
      }
      case "components":
      case "fixVersions":
      case "affectsVersions": {
        next = normalizeIdList(value, input.field === "components" ? MAX_ITEM_COMPONENTS : MAX_ITEM_VERSIONS);
        if (!next) throw invalid();
        break;
      }
    }
    if (sameFieldValue(input.field, next, current) && input.field !== "labels") {
      return { entry: null, imagesLeftOut };
    }
    if (isIdListField(input.field)) {
      // Same project, not archived when new, none on a subtask for versions (Phase 15 D11, D12).
      next = await writeItemList(tx, item, level, input.field, next, current as string[]);
    }
    if (input.field === "labels") {
      // A change of case alone is still a change people may want.
      if (JSON.stringify(next) === JSON.stringify(current)) return { entry: null, imagesLeftOut };
      await replaceLabels(tx, item.id, next as string[]);
    }
    await tx
      .update(workItems)
      .set({ ...changes, version: sql`${workItems.version} + 1`, updatedAt: sql`now()` })
      .where(eq(workItems.id, item.id));
    return { entry: { field: input.field, from: current, to: next }, imagesLeftOut };
  }
}

/**
 * People who can browse the project, by name, for mentions and restrictions: for anyone who may
 * create or edit items there (D7). Name only, at most 10.
 */
export async function findProjectPeople(
  database: Database,
  actor: Actor | null,
  input: { projectId: string; query: string },
) {
  return withTransaction(database, async (tx) => {
    const { project, permissions } = await requireProjectPermission(
      tx,
      actor,
      { id: input.projectId },
      "project.browse",
    );
    if (!permissions.has("items.edit") && !permissions.has("items.create")) {
      throw new AppError("forbidden");
    }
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
          holdsOnProject(sql`${users.id}`, project.id, "project.browse"),
        ),
      )
      .orderBy(asc(sql`lower(${users.name})`), asc(users.id))
      .limit(10);
  });
}

/**
 * People who can be assigned, by name: they hold "be assigned", and for an existing item can see it
 * (D6, D7). For anyone who may assign. Name only, at most 10.
 */
export async function findAssignees(
  database: Database,
  actor: Actor | null,
  input: { projectId: string; itemId?: string; query: string },
) {
  return withTransaction(database, async (tx) => {
    const { project } = input.itemId
      ? await requireItemPermission(tx, actor, { id: input.itemId }, "items.assign")
      : await requireProjectPermission(tx, actor, { id: input.projectId }, "items.assign");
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
            ? holdsOnItem(sql`${users.id}`, input.itemId, "items.be-assigned")
            : holdsOnProject(sql`${users.id}`, project.id, "items.be-assigned"),
        ),
      )
      .orderBy(asc(sql`lower(${users.name})`), asc(users.id))
      .limit(10);
  });
}

/** Labels already used in the project, only from items the reader can view (D5). */
export async function suggestLabels(
  database: Database,
  actor: Actor | null,
  input: { projectId: string; prefix: string },
) {
  return withTransaction(database, async (tx) => {
    const { user, project } = await requireProjectPermission(
      tx,
      actor,
      { id: input.projectId },
      "project.browse",
    );
    const prefix = `${input.prefix.trim().toLowerCase().replace(/[\\%_]/g, "\\$&")}%`;
    const rows = await tx
      .selectDistinctOn([sql`lower(${workItemLabels.label})`], { label: workItemLabels.label })
      .from(workItemLabels)
      .innerJoin(workItems, eq(workItems.id, workItemLabels.itemId))
      .where(
        and(
          eq(workItems.projectId, project.id),
          sql`lower(${workItemLabels.label}) like ${prefix}`,
          itemFilter(user.id, "project.browse", project.id),
        ),
      )
      .orderBy(sql`lower(${workItemLabels.label})`, asc(workItemLabels.label))
      .limit(20);
    return rows.map((row) => row.label);
  });
}
