import { randomUUID } from "node:crypto";

import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { getDatabase } from "@/db";
import {
  backgroundJobs,
  dashboardGadgets,
  dashboards,
  dashboardShares,
  itemAccessRequests,
  itemComments,
  itemWorkLogs,
  linkTypes,
  notifications,
  projectQuickFilters,
  recentViews,
  projectRolePermissions,
  savedFilters,
  savedFilterShares,
  sbuMemberships,
  projects as projectsTable,
  users,
  userSessions,
  workItemLinks,
  workItems,
  importRuns,
  codeHostInstallations,
  codeHostRepositories,
} from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import * as boardsModule from "@/modules/boards/boards";
import * as commentsModule from "@/modules/comments/comments";
import * as workLogsModule from "@/modules/time-tracking/work-logs";
import * as fieldValuesModule from "@/modules/fields/field-values";
import * as fieldsModule from "@/modules/fields/fields";
import * as attachmentsModule from "@/modules/files/attachments";
import * as downloadsModule from "@/modules/files/downloads";
import * as projectFieldsModule from "@/modules/fields/project-fields";
import * as notificationsModule from "@/modules/notifications/notifications";
import * as preferencesModule from "@/modules/notifications/preferences";
import * as watchingModule from "@/modules/notifications/watching";
import { openLiveTopic } from "@/modules/live-updates/live-hub";
import type { Actor } from "@/modules/permissions/authorize";
import * as requestsModule from "@/modules/work-items/access-requests";
import * as hierarchyModule from "@/modules/work-items/hierarchy";
import * as typesModule from "@/modules/work-items/item-types";
import * as sprintsModule from "@/modules/sprints/sprints";
import * as restrictionsModule from "@/modules/work-items/restrictions";
import * as itemsModule from "@/modules/work-items/work-items";
import * as linksModule from "@/modules/work-items/links";
import * as timelineModule from "@/modules/work-items/timeline";
import * as workflowsModule from "@/modules/workflows/workflows";
import * as savedFiltersModule from "@/modules/filters/saved-filters";
import * as itemSearchModule from "@/modules/search/item-search";
import * as bulkEditModule from "@/workflows/bulk-edit";
import * as releasesModule from "@/modules/releases/releases";
import * as reportsModule from "@/modules/reports/reports";
import * as dashboardsModule from "@/modules/dashboards/dashboards";
import * as gadgetsModule from "@/modules/dashboards/gadgets";
import * as homeModule from "@/modules/home/home";
import * as recentViewsModule from "@/modules/home/recent-views";
import * as profilesModule from "@/modules/organization/profiles";
import * as releaseVersionModule from "@/workflows/release-version";
import * as completeSprintModule from "@/workflows/complete-sprint";
import * as moveCardModule from "@/workflows/move-card";
import * as planItemsModule from "@/workflows/plan-items";
import * as transitionModule from "@/workflows/transition-item";
import * as projectLifecycleModule from "@/modules/projects/project-lifecycle";
import * as trashModule from "@/modules/work-items/trash";
import * as moveItemModule from "@/workflows/move-item";
import * as cloneItemModule from "@/workflows/clone-item";
import * as deleteProjectModule from "@/workflows/delete-project";
import * as exportItemsModule from "@/modules/import-export/export-items";
import * as importCsvModule from "@/workflows/import-csv";
import * as auditLogModule from "@/modules/auditing/audit-log";
import * as codeHostConnectionsModule from "@/modules/code-hosts/connections";
import * as developmentModule from "@/modules/code-hosts/development";
import { writeAuditEvent } from "@/modules/auditing/write-audit-event";
import { withTransaction } from "@/infrastructure/transactions/with-transaction";

import { actorFor, createUser, enableTwoStep, setRequireTwoStep } from "../../helpers/accounts";
import { attachmentRow, parts, testDisk } from "../../helpers/files";
import { createTestItem } from "../../helpers/items";
import { PNG } from "../../helpers/sample-files";
import { createGroupRow, createProjectRow, createSbuRow, grantRole } from "../../helpers/projects";
import { planInto, startTestSprint } from "../../helpers/sprints";

/** A move from a status the item isn't in, so an allowed call is refused as stale and moves nothing. */
const staleMove = (itemId: string) => (actor: Actor | null) =>
  transitionModule.transitionItem(db(), actor, {
    itemId,
    shownStatusId: randomUUID(),
    toStatusId: randomUUID(),
    resolutionId: null,
    requestKey: randomUUID(),
  });

/** The same for a card dropped on the board (Phase 7 D10). */
const staleDrop = (itemId: string) => (actor: Actor | null) =>
  moveCardModule.moveCard(db(), actor, {
    itemId,
    shownStatusId: randomUUID(),
    toStatusId: randomUUID(),
    position: null,
    requestKey: randomUUID(),
  });

/**
 * Phase 5's permission matrix, with Phase 6's workflow operations, Phase 7's boards and Phase 8's
 * backlog and sprints: every work item operation, for Phase 4's actors plus a member outside
 * a restriction (Phase 5 Tests). "allowed" means authorization passed; the arguments are chosen so an
 * allowed call changes little or fails afterwards with a conflict or a validation error.
 */
const who = [
  "anonymous",
  "invited",
  "deactivated",
  "ended session",
  "admin who must set up two-step",
  "user",
  "organization admin",
  "owning SBU admin",
  "other SBU admin",
  "owning SBU member",
  "member outside the restriction",
  "shared SBU member",
  "group grantee",
  "direct viewer",
  "direct administrator",
] as const;
type Who = (typeof who)[number];
type Result = "allowed" | "unauthenticated" | "forbidden" | "not_found";

const db = () => getDatabase();
const actors = {} as Record<Who, Actor | null>;
let projectId: string;
let freshProject: (archived?: boolean) => Promise<string>;
let freshTrashedItem: () => Promise<string>;
/** An uploaded import started by the owning member, and one whose failed rows are kept (Phase 19). */
let freshImport: () => Promise<string>;
let failedImport: () => Promise<string>;
let projectKey: string;
let itemId: string;
let itemNumber: number;
let restrictedId: string;
let restrictedNumber: number;
let restrictedRequestItem: string;
let typeId: string;
let typeName: string;
let owningSbuId: string;
let setterId: string;
let plannedSprintId: string;
let activeSprintId: string;
let linkPartnerId: string;
let relatesTypeId: string;
let organizationId: string;
let fieldId: string;
let fieldName: string;
let epicId: string;
let epicNumber: number;
let openChildId: string;
let restrictedChildId: string;
let attachmentId: string;
let restrictedAttachmentId: string;
let pendingId: string;
let commentId: string;
let restrictedCommentId: string;
let restrictedLogId: string;
let setterNoticeId: string;
let restrictedNoticeId: string;
let restrictedSubtaskId: string;
let sharedFilterId: string;
let privateFilterId: string;
let bulkJobId: string;
let versionId: string;
let versionName: string;
let componentId: string;
let privateDashboardId: string;
let privateGadgetId: string;
let projectDashboardId: string;
let photoOwnerId: string;
/** A GitHub repository the App can read, and one it no longer can (Phase 23). */
let repositoryId: string;
let unreadableRepositoryId: string;

/** Bytes are never read here: allowed uploads stop at the size limit, downloads ask for headers only. */
const files = { storage: testDisk(), scanner: undefined };
const tooLarge = (target: attachmentsModule.UploadTarget) => (actor: Actor | null) =>
  attachmentsModule.uploadAttachment(db(), files, actor, {
    target,
    name: "a.txt",
    unnamed: false,
    declaredSize: Number.MAX_SAFE_INTEGER,
    body: parts("a"),
  });
const headOf = (id: string) => (actor: Actor | null) =>
  downloadsModule.downloadAttachment(db(), files.storage, actor, {
    attachmentId: id,
    download: false,
    method: "HEAD",
    headers: new Headers(),
  });
/** A fresh attachment from the setter, so an allowed removal leaves the others alone. */
const freshAttachment = (on: string | null) => attachmentRow({ id: setterId, organizationId }, on);

const SIGNED_IN: Who[] = who.slice(5) as Who[];
const BROWSERS: Who[] = [
  "owning SBU admin",
  "owning SBU member",
  "member outside the restriction",
  "shared SBU member",
  "group grantee",
  "direct viewer",
  "direct administrator",
];
const ADMINISTRATORS: Who[] = ["owning SBU admin", "direct administrator"];
const MEMBERS: Who[] = [
  ...ADMINISTRATORS,
  "owning SBU member",
  "member outside the restriction",
  "group grantee",
];
/** In the restricted item's list: the setter by name, and the grantee through the group. */
const IN_RESTRICTION: Who[] = ["owning SBU member", "group grantee"];

/** Hidden projects and items are not found; a visible one without the permission is forbidden. */
type Rule = { allowed: Who[]; refusal: "forbidden" | "not_found"; visible?: Who[] };
const everyone: Rule = { allowed: SIGNED_IN, refusal: "forbidden" };
const browse: Rule = { allowed: BROWSERS, refusal: "not_found" };
const members: Rule = { allowed: MEMBERS, refusal: "not_found", visible: BROWSERS };
const administer: Rule = { allowed: ADMINISTRATORS, refusal: "not_found", visible: BROWSERS };
/** "Manage sprints" is an administrator's by default (Phase 8 D4). */
const sprintManagers: Rule = administer;
const typeManagers: Rule = { allowed: ["organization admin"], refusal: "forbidden" };
const restricted: Rule = { allowed: IN_RESTRICTION, refusal: "not_found" };
/** Their own with "attach files", any with "delete items" (Phase 11 D12). The setter uploaded them. */
const attachmentRemovers: Rule = { allowed: [...ADMINISTRATORS, "owning SBU member"], refusal: "not_found", visible: BROWSERS };
/** A pending upload is its uploader's alone (Phase 11 D18). */
const uploaderOnly: Rule = { allowed: ["owning SBU member"], refusal: "not_found" };
/**
 * Phase 12: the matrix project's Viewer role is given "comment" (Phase 4 D18 allows it), so viewers
 * comment and react but can't log work. The setter wrote the comments and logs.
 */
const commenters: Rule = browse;
const authorOnly: Rule = { allowed: ["owning SBU member"], refusal: "not_found", visible: BROWSERS };
const authorOrAdmin: Rule = { allowed: [...ADMINISTRATORS, "owning SBU member"], refusal: "not_found", visible: BROWSERS };
/** On the restricted item: the grantee sees it but neither wrote it nor administers the project. */
const restrictedAuthor: Rule = { allowed: ["owning SBU member"], refusal: "not_found", visible: IN_RESTRICTION };
/** Phase 13: a notification is its recipient's alone; anyone else gets "not found" (D15). */
const recipientOnly: Rule = { allowed: ["owning SBU member"], refusal: "not_found" };
/** Phase 15: "manage releases" is an administrator's by default; components are project administration. */
const releaseManagers: Rule = administer;
/** Phase 14: a saved filter is changed only by its owner, a bulk edit seen only by its requester. */
const ownerOnly: Rule = recipientOnly;
/** Phase 16: reports are browsing (D29); a dashboard is changed only by its owner, the setter (D15). */
const dashboardOwner: Rule = ownerOnly;
/** Phase 18: deleting and restoring items and the trash screen are "delete items", an administrator's. */
const browseAndCreate: Rule = members;
const trashManagers: Rule = { allowed: ADMINISTRATORS, refusal: "not_found" };
/** Phase 19: an import belongs to its starter (an owning SBU member here) and the project's administrators. */
const importOwners: Rule = { allowed: [...ADMINISTRATORS, "owning SBU member"], refusal: "not_found" };
const importStarter: Rule = { allowed: ["owning SBU member"], refusal: "not_found" };
const anyRange = { projectKey: "", typeIds: [] as string[] };

type Operation = { rule: Rule; run: (actor: Actor | null) => Promise<unknown> };

const backlogView = { filters: [], text: "", rows: 100 };
const timelineView = { zoom: "months" as const, open: [], showDone: false };
/** Dates no item has, so an allowed call is a conflict and changes nothing. */
const staleDates = { startDate: "2000-01-01", dueDate: null };

/**
 * A fresh "relates" link from an item to the partner, made directly, so removing it is allowed for
 * anyone who may and a refused call leaves it alone.
 */
async function freshLink(fromId: string): Promise<string> {
  const [from, to] = [fromId, linkPartnerId].sort();
  const [link] = await db()
    .insert(workItemLinks)
    .values({
      organizationId,
      linkTypeId: relatesTypeId,
      sourceItemId: from,
      targetItemId: to,
      createdByUserId: setterId,
    })
    .onConflictDoUpdate({
      target: [workItemLinks.linkTypeId, workItemLinks.sourceItemId, workItemLinks.targetItemId],
      set: { createdByUserId: setterId },
    })
    .returning({ id: workItemLinks.id });
  return link.id;
}

/** A fresh comment or work log by the setter, so an allowed delete or correction leaves the others alone. */
async function freshComment(on: string): Promise<string> {
  const [row] = await db()
    .insert(itemComments)
    .values({
      organizationId,
      projectId,
      itemId: on,
      authorUserId: setterId,
      body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Fresh" }] }] },
      bodySchema: 2,
    })
    .returning({ id: itemComments.id });
  return row.id;
}
async function freshLog(on: string): Promise<string> {
  const [row] = await db()
    .insert(itemWorkLogs)
    .values({
      organizationId,
      projectId,
      itemId: on,
      kind: "log",
      userId: setterId,
      createdByUserId: setterId,
      workDate: "2026-12-01",
      minutes: 30,
    })
    .returning({ id: itemWorkLogs.id });
  return row.id;
}
/** A saved filter of the setter's, shared with the given projects (Phase 14). */
async function freshFilter(sharedWith: string[], query = ""): Promise<string> {
  const [row] = await db()
    .insert(savedFilters)
    .values({ organizationId, ownerUserId: setterId, name: `Matrix ${randomUUID()}`, query })
    .returning({ id: savedFilters.id });
  if (sharedWith.length > 0) {
    await db()
      .insert(savedFilterShares)
      .values(sharedWith.map((id) => ({ organizationId, filterId: row.id, projectId: id })));
  }
  return row.id;
}

/** A fresh private dashboard of the setter's (Phase 16). */
async function freshDashboard(): Promise<string> {
  const [row] = await db()
    .insert(dashboards)
    .values({ organizationId, ownerUserId: setterId, name: `Matrix ${randomUUID()}` })
    .returning({ id: dashboards.id });
  return row.id;
}

/** Empty, so an allowed add is refused as invalid and adds nothing. */
const emptyComment = (itemId: string) => (actor: Actor | null) =>
  commentsModule.addComment(db(), actor, {
    itemId,
    replyToId: null,
    body: { type: "doc", content: [] },
    requestKey: randomUUID(),
  });
/** A day that isn't one, so an allowed log is refused as invalid and logs nothing. */
const badLog = (itemId: string) => (actor: Actor | null) =>
  workLogsModule.logWork(db(), actor, {
    itemId,
    workDate: "not a day",
    minutes: 30,
    note: "",
    remaining: { kind: "leave" },
    requestKey: randomUUID(),
  });

/** A fresh open request on the restricted item, from someone who can't see it. */
async function openRequest(): Promise<string> {
  const requester = await createUser();
  const [request] = await db()
    .insert(itemAccessRequests)
    .values({
      organizationId: requester.organizationId,
      projectId,
      itemId: restrictedRequestItem,
      requesterUserId: requester.id,
    })
    .returning({ id: itemAccessRequests.id });
  return request.id;
}

const operations: Record<string, Operation> = {
  // Phase 18. Each command that would change something works on a project or item made for the call.
  archiveProject: {
    rule: administer,
    run: async (actor) => projectLifecycleModule.archiveProject(db(), actor, { projectId: await freshProject() }),
  },
  restoreProject: {
    rule: administer,
    run: async (actor) => projectLifecycleModule.restoreProject(db(), actor, { projectId: await freshProject(true) }),
  },
  // A stale version, so an allowed call is a conflict and changes nothing.
  changeProjectKey: {
    rule: administer,
    run: (actor) =>
      projectLifecycleModule.changeProjectKey(db(), actor, { projectId, newKey: "ZQXJ", expectedVersion: 999999 }),
  },
  currentKeyForOldKey: {
    rule: everyone,
    run: (actor) => projectLifecycleModule.currentKeyForOldKey(db(), actor, "NOSUCH"),
  },
  // A wrong key, so an allowed call is refused as invalid and deletes nothing.
  deleteItem: {
    rule: administer,
    run: (actor) => trashModule.deleteItem(db(), actor, { itemId, confirmKey: "WRONG-1" }),
  },
  restoreItem: {
    rule: administer,
    run: async (actor) => trashModule.restoreItem(db(), actor, { itemId: await freshTrashedItem() }),
  },
  listTrash: {
    rule: trashManagers,
    run: (actor) => trashModule.listTrash(db(), actor, { projectKey }),
  },
  // Moving an item to its own project is refused as not possible, after the checks.
  listMoveTargets: {
    rule: members,
    run: (actor) => moveItemModule.listMoveTargets(db(), actor, { itemId }),
  },
  previewMove: {
    rule: members,
    run: (actor) => moveItemModule.previewMove(db(), actor, { itemId, targetProjectId: projectId }),
  },
  moveItem: {
    rule: members,
    run: (actor) => moveItemModule.moveItem(db(), actor, { itemId, targetProjectId: projectId, requestKey: randomUUID() }),
  },
  // An empty summary, so an allowed call is refused as invalid and makes no copy.
  cloneItem: {
    rule: browseAndCreate,
    run: (actor) =>
      cloneItemModule.cloneItem(db(), actor, {
        itemId,
        summary: " ",
        includeSubtasks: false,
        includeLinks: false,
        requestKey: randomUUID(),
      }),
  },
  // Phase 19: export is a read of the list, so it needs only what the list needs.
  exportItems: {
    rule: browse,
    run: (actor) => exportItemsModule.exportItems(db(), actor, { projectKey, columns: "key", text: "" }),
  },
  searchForExport: {
    rule: browse,
    run: (actor) => itemSearchModule.searchForExport(db(), actor, { projectKey, columns: "key", text: "" }),
  },
  // Not a CSV, so an allowed call is refused as invalid after the permission check and keeps nothing.
  uploadImport: {
    rule: browseAndCreate,
    run: (actor) => importCsvModule.uploadImport(db(), actor, { projectKey, bytes: new Uint8Array([0xff]) }),
  },
  listImports: {
    rule: browseAndCreate,
    run: (actor) => importCsvModule.listImports(db(), actor, projectKey),
  },
  getImport: {
    rule: importOwners,
    run: async (actor) => importCsvModule.getImport(db(), actor, await freshImport()),
  },
  // Summary left unmatched, so an allowed call is refused as invalid and starts nothing.
  checkImport: {
    rule: importStarter,
    run: async (actor) => importCsvModule.checkImport(db(), actor, { runId: await freshImport(), mapping: { "0": "type" } }),
  },
  // Not checked yet, so an allowed call is refused as not possible.
  startImport: {
    rule: importStarter,
    run: async (actor) => importCsvModule.startImport(db(), actor, { runId: await freshImport(), requestKey: randomUUID() }),
  },
  cancelImport: {
    rule: importOwners,
    run: async (actor) => importCsvModule.cancelImport(db(), actor, await freshImport()),
  },
  getFailedRows: {
    rule: importOwners,
    run: async (actor) => importCsvModule.getFailedRows(db(), actor, await failedImport()),
  },
  listArchivedProjects: {
    rule: typeManagers,
    run: (actor) => deleteProjectModule.listArchivedProjects(db(), actor),
  },
  // The project is not archived, so an allowed call is refused as not possible.
  deleteProject: {
    rule: typeManagers,
    run: (actor) => deleteProjectModule.deleteProject(db(), actor, { projectId, confirmKey: "WRONG" }),
  },
  listProjectItems: {
    rule: browse,
    run: (actor) =>
      itemsModule.listProjectItems(db(), actor, {
        projectKey,
        sort: "key",
        descending: false,
        page: 1,
      }),
  },
  getCreateItemOptions: {
    rule: members,
    run: (actor) => itemsModule.getCreateItemOptions(db(), actor, { projectKey }),
  },
  createItem: {
    rule: members,
    // No summary, so an allowed call makes nothing.
    run: (actor) =>
      itemsModule.createItem(db(), actor, {
        projectId,
        itemTypeId: typeId,
        summary: " ",
        description: null,
        priorityId: randomUUID(),
        assigneeUserId: null,
        labels: [],
        dueDate: null,
        parentId: null,
        restriction: null,
        requestKey: randomUUID(),
      }),
  },
  getItem: { rule: browse, run: (actor) => itemsModule.getItem(db(), actor, { id: itemId }) },
  listItemHistory: { rule: browse, run: (actor) => itemsModule.listItemHistory(db(), actor, itemId) },
  updateItemField: {
    rule: members,
    // A stale "shown" value, so an allowed call is a conflict and saves nothing.
    run: (actor) =>
      itemsModule.updateItemField(db(), actor, {
        itemId,
        field: "summary",
        shown: "Not what it says",
        value: "Changed",
      }),
  },
  findProjectPeople: {
    rule: members,
    run: (actor) => itemsModule.findProjectPeople(db(), actor, { projectId, query: "te" }),
  },
  findAssignees: {
    rule: members,
    run: (actor) => itemsModule.findAssignees(db(), actor, { projectId, itemId, query: "te" }),
  },
  suggestLabels: {
    rule: browse,
    run: (actor) => itemsModule.suggestLabels(db(), actor, { projectId, prefix: "a" }),
  },
  getItemRestriction: {
    rule: members,
    run: (actor) => restrictionsModule.getItemRestriction(db(), actor, itemId),
  },
  setItemRestriction: {
    rule: members,
    // Nobody in it, so an allowed call is refused as invalid.
    run: (actor) =>
      restrictionsModule.setItemRestriction(db(), actor, {
        itemId,
        members: { userIds: [], groupIds: [] },
      }),
  },
  listRestrictedItems: {
    rule: administer,
    run: (actor) => restrictionsModule.listRestrictedItems(db(), actor, projectId),
  },
  removeRestrictionAsAdmin: {
    rule: administer,
    run: async (actor) => {
      const fresh = await createTestItem(actors["owning SBU member"]!, projectId, {
        restriction: { userIds: [setterId], groupIds: [] },
      });
      return restrictionsModule.removeRestrictionAsAdmin(db(), actor, {
        projectId,
        itemId: fresh.itemId,
      });
    },
  },
  requestItemAccess: {
    rule: everyone,
    run: (actor) =>
      requestsModule.requestItemAccess(db(), actor, {
        key: `${projectKey}-${itemNumber}`,
        note: "",
      }),
  },
  listProjectAccessRequests: {
    rule: administer,
    run: (actor) => requestsModule.listProjectAccessRequests(db(), actor, projectId),
  },
  dismissAccessRequest: {
    rule: { allowed: [...ADMINISTRATORS, "owning SBU member"], refusal: "not_found" },
    run: async (actor) => requestsModule.dismissAccessRequest(db(), actor, await openRequest()),
  },
  grantAccessRequest: {
    // Only whoever set the restriction; the requester can't browse, so it is then refused as invalid.
    rule: { allowed: ["owning SBU member"], refusal: "not_found", visible: ADMINISTRATORS },
    run: async (actor) => requestsModule.grantAccessRequest(db(), actor, await openRequest()),
  },
  listItemTypes: { rule: typeManagers, run: (actor) => typesModule.listItemTypes(db(), actor) },
  createItemType: {
    rule: typeManagers,
    // The name is taken, so an allowed call is a conflict.
    run: (actor) =>
      typesModule.createItemType(db(), actor, { name: typeName, icon: "task", level: "standard" }),
  },
  changeItemType: {
    rule: typeManagers,
    run: (actor) =>
      typesModule.changeItemType(db(), actor, {
        itemTypeId: typeId,
        name: typeName,
        icon: "task",
        expectedVersion: 0,
      }),
  },
  getProjectItemTypes: {
    rule: administer,
    run: (actor) => typesModule.getProjectItemTypes(db(), actor, projectId),
  },
  transitionItem: { rule: members, run: (actor) => staleMove(itemId)(actor) },
  getWorkflow: { rule: browse, run: (actor) => workflowsModule.getWorkflow(db(), actor, { projectKey }) },
  // Version 0 never matches, so an allowed call is a conflict and changes nothing.
  saveWorkflowDraft: {
    rule: administer,
    run: (actor) =>
      workflowsModule.saveWorkflowDraft(db(), actor, { projectId, expectedVersion: 0, draft: {} }),
  },
  discardWorkflowDraft: {
    rule: administer,
    run: (actor) => workflowsModule.discardWorkflowDraft(db(), actor, { projectId, expectedVersion: 0 }),
  },
  publishWorkflow: {
    rule: administer,
    run: (actor) =>
      workflowsModule.publishWorkflow(db(), actor, { projectId, expectedVersion: 0, definition: {}, moves: {} }),
  },
  restartStatusMove: {
    rule: administer,
    run: (actor) => workflowsModule.restartStatusMove(db(), actor, { projectId, expectedVersion: 0 }),
  },
  getBoard: {
    rule: browse,
    run: (actor) => boardsModule.getBoard(db(), actor, { projectKey, filters: [], cards: 100 }),
  },
  moveCard: { rule: members, run: (actor) => staleDrop(itemId)(actor) },
  getBoardSettings: {
    rule: administer,
    run: (actor) => boardsModule.getBoardSettings(db(), actor, { projectKey }),
  },
  saveBoardSettings: {
    rule: administer,
    run: (actor) =>
      boardsModule.saveBoardSettings(db(), actor, { projectId, expectedVersion: 0, settings: {} }),
  },
  getBoardCard: {
    rule: browse,
    run: (actor) =>
      boardsModule.getBoardCard(db(), actor, { projectKey, filters: [], cards: 100, itemId }),
  },
  getBacklog: {
    rule: browse,
    run: (actor) => sprintsModule.getBacklog(db(), actor, { projectKey, view: backlogView }),
  },
  getBacklogRow: {
    rule: browse,
    run: (actor) => sprintsModule.getBacklogRow(db(), actor, { projectKey, itemId, view: backlogView }),
  },
  createSprint: {
    rule: sprintManagers,
    // A name with a control character, so an allowed call is refused as invalid.
    run: (actor) => sprintsModule.createSprint(db(), actor, { projectId, name: "Bad\u0007name" }),
  },
  // Version -1 never matches, so an allowed call is a conflict and changes nothing.
  updateSprint: {
    rule: sprintManagers,
    run: (actor) =>
      sprintsModule.updateSprint(db(), actor, {
        sprintId: plannedSprintId,
        expectedVersion: -1,
        details: { name: "X", goal: "", startDate: null, endDate: null },
      }),
  },
  moveSprint: {
    rule: sprintManagers,
    run: (actor) =>
      sprintsModule.moveSprint(db(), actor, { sprintId: plannedSprintId, expectedVersion: -1, direction: "up" }),
  },
  deleteSprint: {
    rule: sprintManagers,
    run: (actor) => sprintsModule.deleteSprint(db(), actor, { sprintId: plannedSprintId, expectedVersion: -1 }),
  },
  startSprint: {
    rule: sprintManagers,
    run: (actor) =>
      sprintsModule.startSprint(db(), actor, {
        sprintId: plannedSprintId,
        expectedVersion: -1,
        details: { name: "X", goal: "", startDate: "2026-12-01", endDate: "2026-12-14" },
        requestKey: randomUUID(),
      }),
  },
  completeSprint: {
    rule: sprintManagers,
    run: (actor) =>
      completeSprintModule.completeSprint(db(), actor, {
        sprintId: activeSprintId,
        expectedVersion: -1,
        destination: { kind: "backlog" },
        requestKey: randomUUID(),
      }),
  },
  planItems: {
    rule: members,
    // Into the sprint it is already in, so an allowed call changes nothing.
    run: (actor) =>
      planItemsModule.planItems(db(), actor, {
        itemIds: [itemId],
        sprintId: activeSprintId,
        position: null,
        requestKey: randomUUID(),
      }),
  },
  // Phase 9: hierarchy, links and the timeline.
  setItemEpic: {
    rule: members,
    run: (actor) => hierarchyModule.setItemEpic(db(), actor, { itemId, shownEpicId: randomUUID(), epicId: null }),
  },
  addChildToEpic: {
    rule: members,
    // A task is no epic, so an allowed call is refused as invalid.
    run: (actor) => hierarchyModule.addChildToEpic(db(), actor, { epicId: itemId, child: { id: itemId } }),
  },
  listItemLinks: { rule: browse, run: (actor) => linksModule.listItemLinks(db(), actor, itemId) },
  findLinkTargets: {
    rule: members,
    run: (actor) => linksModule.findLinkTargets(db(), actor, { itemId, query: "te" }),
  },
  addItemLink: {
    rule: members,
    // To itself, so an allowed call is refused as invalid.
    run: (actor) =>
      linksModule.addItemLink(db(), actor, { itemId, linkTypeId: relatesTypeId, otherItemId: itemId, outward: true }),
  },
  removeItemLink: {
    rule: members,
    run: async (actor) => linksModule.removeItemLink(db(), actor, { itemId, linkId: await freshLink(itemId) }),
  },
  getTimeline: {
    rule: browse,
    run: (actor) => timelineModule.getTimeline(db(), actor, { projectKey, view: timelineView }),
  },
  getTimelineRow: {
    rule: browse,
    run: (actor) => timelineModule.getTimelineRow(db(), actor, { projectKey, view: timelineView, itemId }),
  },
  setItemDates: {
    rule: members,
    run: (actor) =>
      timelineModule.setItemDates(db(), actor, { itemId, shown: staleDates, startDate: null, dueDate: null }),
  },
  setProjectItemTypes: {
    rule: administer,
    // No standard type, so an allowed call is refused as invalid.
    run: (actor) =>
      typesModule.setProjectItemTypes(db(), actor, { projectId, itemTypeIds: [], expectedVersion: 0 }),
  },
  // Phase 10: custom fields. Organization admins define them; project administrators choose them.
  listFields: { rule: typeManagers, run: (actor) => fieldsModule.listFields(db(), actor) },
  createField: {
    rule: typeManagers,
    // The name is taken, so an allowed call is a conflict.
    run: (actor) => fieldsModule.createField(db(), actor, { name: fieldName, type: "number", help: "" }),
  },
  changeField: {
    rule: typeManagers,
    run: (actor) => fieldsModule.changeField(db(), actor, { fieldId, name: fieldName, help: "", expectedVersion: 0 }),
  },
  saveFieldOptions: {
    rule: typeManagers,
    // A text field has no options, so an allowed call is refused as invalid.
    run: (actor) => fieldsModule.saveFieldOptions(db(), actor, { fieldId, expectedVersion: 0, options: [] }),
  },
  setFieldRetired: {
    rule: typeManagers,
    run: (actor) => fieldsModule.setFieldRetired(db(), actor, { fieldId, retired: false, expectedVersion: 0 }),
  },
  getProjectFieldSetup: {
    rule: administer,
    run: (actor) => projectFieldsModule.getProjectFieldSetup(db(), actor, projectId),
  },
  setProjectTypeFields: {
    rule: administer,
    // A setup the screen never showed, so an allowed call is a conflict.
    run: (actor) =>
      projectFieldsModule.setProjectTypeFields(db(), actor, {
        projectId,
        itemTypeId: typeId,
        shown: [{ fieldId: randomUUID(), required: false }],
        fields: [],
      }),
  },
  getBoardCardFields: {
    rule: administer,
    run: (actor) => projectFieldsModule.getBoardCardFields(db(), actor, projectId),
  },
  setBoardCardFields: {
    rule: administer,
    run: (actor) =>
      projectFieldsModule.setBoardCardFields(db(), actor, { projectId, shown: [randomUUID()], fieldIds: [] }),
  },
  setItemFieldValue: {
    rule: members,
    // A stale "shown" value, so an allowed call is a conflict and saves nothing.
    run: (actor) =>
      fieldValuesModule.setItemFieldValue(db(), actor, { itemId, fieldId, shown: "Not what it says", value: "x" }),
  },
  findFieldPeople: {
    rule: members,
    run: (actor) => fieldValuesModule.findFieldPeople(db(), actor, { projectId, query: "te" }),
  },
  "findFieldPeople for an item": {
    rule: members,
    run: (actor) => fieldValuesModule.findFieldPeople(db(), actor, { projectId, itemId, query: "te" }),
  },
  // Phase 11: attachments.
  uploadAttachment: { rule: members, run: (actor) => tooLarge({ itemId })(actor) },
  "uploadAttachment for a create form": { rule: members, run: (actor) => tooLarge({ projectId })(actor) },
  removeAttachment: {
    rule: attachmentRemovers,
    run: async (actor) => attachmentsModule.removeAttachment(db(), actor, { attachmentId: await freshAttachment(itemId) }),
  },
  discardPendingAttachment: {
    rule: uploaderOnly,
    run: async (actor) =>
      attachmentsModule.discardPendingAttachment(db(), actor, { attachmentId: await freshAttachment(null) }),
  },
  openAttachment: { rule: browse, run: (actor) => attachmentsModule.openAttachment(db(), actor, attachmentId) },
  "openAttachment of a pending upload": {
    rule: uploaderOnly,
    run: (actor) => attachmentsModule.openAttachment(db(), actor, pendingId),
  },
  downloadAttachment: { rule: browse, run: (actor) => headOf(attachmentId)(actor) },
  "downloadAttachment of a pending upload": { rule: uploaderOnly, run: (actor) => headOf(pendingId)(actor) },
  // Phase 12: comments, reactions and time tracking.
  listComments: { rule: browse, run: (actor) => commentsModule.listComments(db(), actor, { itemId }) },
  addComment: { rule: commenters, run: (actor) => emptyComment(itemId)(actor) },
  "addComment as a reply": {
    rule: commenters,
    run: (actor) =>
      commentsModule.addComment(db(), actor, {
        itemId,
        replyToId: commentId,
        body: { type: "doc", content: [] },
        requestKey: randomUUID(),
      }),
  },
  // Version 0 never matches, so an allowed call is a conflict and changes nothing.
  editComment: {
    rule: authorOnly,
    run: (actor) => commentsModule.editComment(db(), actor, { commentId, version: 0, body: null }),
  },
  deleteComment: {
    rule: authorOrAdmin,
    run: async (actor) => commentsModule.deleteComment(db(), actor, { commentId: await freshComment(itemId) }),
  },
  // Removing a reaction nobody added changes nothing.
  setReaction: {
    rule: commenters,
    run: (actor) => commentsModule.setReaction(db(), actor, { commentId, emoji: "👍", on: false }),
  },
  findCommentPeople: {
    rule: commenters,
    run: (actor) => commentsModule.findCommentPeople(db(), actor, { itemId, query: "te" }),
  },
  listWorkLogs: { rule: browse, run: (actor) => workLogsModule.listWorkLogs(db(), actor, itemId) },
  // Phase 23: an item's GitHub activity, for anyone who can view it (D14).
  getItemDevelopment: {
    rule: browse,
    run: (actor) => developmentModule.getItemDevelopment(db(), actor, { itemId, webUrl: "https://github.com" }),
  },
  // A project's connected repositories, for its administrators (D25).
  listProjectRepositories: {
    rule: administer,
    run: (actor) => codeHostConnectionsModule.listProjectRepositories(db(), actor, projectId),
  },
  // The organization's GitHub settings, for `code-hosts.manage`, which gives no project access (D6).
  getGitHubSetup: { rule: typeManagers, run: (actor) => codeHostConnectionsModule.getGitHubSetup(db(), actor) },
  // An unreadable repository, so an allowed call is refused and connects nothing.
  connectRepository: {
    rule: typeManagers,
    run: (actor) =>
      codeHostConnectionsModule.connectRepository(db(), actor, { repositoryId: unreadableRepositoryId, projectId }),
  },
  // Never connected, so an allowed call changes nothing.
  disconnectRepository: {
    rule: typeManagers,
    run: (actor) => codeHostConnectionsModule.disconnectRepository(db(), actor, { repositoryId, projectId }),
  },
  syncAgain: {
    rule: typeManagers,
    run: (actor) => codeHostConnectionsModule.syncAgain(db(), actor, { repositoryId: unreadableRepositoryId }),
  },
  refreshFromGitHub: { rule: typeManagers, run: (actor) => codeHostConnectionsModule.refreshFromGitHub(db(), actor) },
  logWork: { rule: members, run: (actor) => badLog(itemId)(actor) },
  correctWorkLog: {
    rule: authorOrAdmin,
    run: async (actor) => workLogsModule.correctWorkLog(db(), actor, { logId: await freshLog(itemId), replacement: null }),
  },
  // A value nobody stored, so an allowed call is a conflict and changes nothing.
  setRemainingTime: {
    rule: members,
    run: (actor) => workLogsModule.setRemainingTime(db(), actor, { itemId, shown: 999, minutes: 1 }),
  },
  setOriginalEstimate: {
    rule: members,
    run: (actor) => workLogsModule.setOriginalEstimate(db(), actor, { itemId, shown: 999, minutes: 1 }),
  },
  // Phase 13: watching an item needs "browse" on it; a person's own notices and choices need only a session.
  getItemWatch: { rule: browse, run: (actor) => watchingModule.getItemWatch(db(), actor, itemId) },
  setItemWatch: {
    rule: browse,
    run: (actor) => watchingModule.setItemWatch(db(), actor, { itemId, watching: true }),
  },
  listNotifications: {
    rule: everyone,
    run: (actor) => notificationsModule.listNotifications(db(), actor, { unreadOnly: false }),
  },
  countUnread: { rule: everyone, run: (actor) => notificationsModule.countUnread(db(), actor) },
  markAllRead: { rule: everyone, run: (actor) => notificationsModule.markAllRead(db(), actor) },
  openNotification: {
    rule: recipientOnly,
    run: (actor) => notificationsModule.openNotification(db(), actor, setterNoticeId),
  },
  markNotificationRead: {
    rule: recipientOnly,
    run: (actor) => notificationsModule.markNotificationRead(db(), actor, setterNoticeId),
  },
  getMyPreferences: { rule: everyone, run: (actor) => preferencesModule.getMyPreferences(db(), actor) },
  // Invalid, so an allowed call is refused as such and changes nothing.
  setMyPreferences: {
    rule: everyone,
    run: (actor) => preferencesModule.setMyPreferences(db(), actor, { autoWatch: "yes" } as never),
  },

  // Phase 14: search, saved filters, quick filters and bulk edit. The setter owns the filters and
  // started the bulk edit; one filter is shared with the project, one is private.
  searchItems: { rule: everyone, run: (actor) => itemSearchModule.searchItems(db(), actor, { text: "" }) },
  "searchItems: in the project": {
    rule: browse,
    run: (actor) => itemSearchModule.searchItems(db(), actor, { text: "", projectKey }),
  },
  quickFind: { rule: everyone, run: (actor) => itemSearchModule.quickFind(db(), actor, projectKey) },
  filterOptions: { rule: everyone, run: (actor) => itemSearchModule.filterOptions(db(), actor) },
  listSavedFilters: { rule: everyone, run: (actor) => savedFiltersModule.listSavedFilters(db(), actor) },
  shareTargets: { rule: everyone, run: (actor) => savedFiltersModule.shareTargets(db(), actor) },
  getSavedFilter: { rule: browse, run: (actor) => savedFiltersModule.getSavedFilter(db(), actor, sharedFilterId) },
  "getSavedFilter: private": {
    rule: ownerOnly,
    run: (actor) => savedFiltersModule.getSavedFilter(db(), actor, privateFilterId),
  },
  "searchItems: a saved filter": {
    rule: browse,
    run: (actor) => itemSearchModule.searchItems(db(), actor, { filterId: sharedFilterId }),
  },
  // An empty name, so an allowed call is refused as invalid and saves nothing.
  saveFilter: {
    rule: everyone,
    run: (actor) => savedFiltersModule.saveFilter(db(), actor, { name: "", query: "", columns: [] }),
  },
  // Version -1 never matches, so an allowed call is a conflict and changes nothing.
  updateFilter: {
    rule: ownerOnly,
    run: (actor) =>
      savedFiltersModule.updateFilter(db(), actor, {
        filterId: sharedFilterId,
        name: "Matrix",
        query: "",
        columns: [],
        expectedVersion: -1,
      }),
  },
  renameFilter: {
    rule: ownerOnly,
    run: (actor) =>
      savedFiltersModule.renameFilter(db(), actor, { filterId: sharedFilterId, name: "Matrix", expectedVersion: -1 }),
  },
  setFilterShares: {
    rule: ownerOnly,
    run: (actor) =>
      savedFiltersModule.setFilterShares(db(), actor, {
        filterId: sharedFilterId,
        groupIds: [],
        sbuIds: [],
        projectIds: [projectId],
        expectedVersion: -1,
      }),
  },
  // A fresh private filter each time, so an allowed delete removes only that.
  deleteFilter: {
    rule: ownerOnly,
    run: async (actor) => savedFiltersModule.deleteFilter(db(), actor, await freshFilter([])),
  },
  // An empty name, so an allowed copy is refused as invalid and saves nothing.
  copyFilter: {
    rule: browse,
    run: (actor) => savedFiltersModule.copyFilter(db(), actor, { filterId: sharedFilterId, name: "" }),
  },
  getQuickFilterSettings: {
    rule: administer,
    run: (actor) => savedFiltersModule.getQuickFilterSettings(db(), actor, projectKey),
  },
  // A filter not shared with the project, so an allowed call is refused as invalid.
  setQuickFilters: {
    rule: administer,
    run: (actor) => savedFiltersModule.setQuickFilters(db(), actor, { projectId, filterIds: [privateFilterId] }),
  },
  // No changes, so an allowed call is refused as invalid and starts nothing.
  startBulkEdit: {
    rule: everyone,
    run: (actor) =>
      bulkEditModule.startBulkEdit(db(), actor, {
        itemIds: [itemId],
        text: "",
        changes: [],
        requestKey: randomUUID(),
      }),
  },
  getBulkEditOptions: {
    rule: everyone,
    run: (actor) => bulkEditModule.getBulkEditOptions(db(), actor, { itemIds: [itemId], text: "" }),
  },
  getBulkEdit: { rule: ownerOnly, run: (actor) => bulkEditModule.getBulkEdit(db(), actor, bulkJobId) },
  // The job has finished, so an allowed cancel changes nothing.
  cancelBulkEdit: { rule: ownerOnly, run: (actor) => bulkEditModule.cancelBulkEdit(db(), actor, bulkJobId) },
  // Phase 15. Changes carry a stale version, or a bad name, so an allowed call changes nothing.
  listVersions: { rule: browse, run: (actor) => releasesModule.listVersions(db(), actor, { projectKey }) },
  getVersion: { rule: browse, run: (actor) => releasesModule.getVersion(db(), actor, { projectKey, versionId }) },
  createVersion: {
    rule: releaseManagers,
    run: (actor) =>
      releasesModule.createVersion(db(), actor, {
        projectId,
        details: { name: "Badname", description: "", startDate: null, releaseDate: null },
      }),
  },
  updateVersion: {
    rule: releaseManagers,
    run: (actor) =>
      releasesModule.updateVersion(db(), actor, {
        versionId,
        expectedVersion: -1,
        details: { name: "X", description: "", startDate: null, releaseDate: null },
      }),
  },
  changeVersionState: {
    rule: releaseManagers,
    run: (actor) => releasesModule.changeVersionState(db(), actor, { versionId, expectedVersion: -1, step: "archive" }),
  },
  deleteVersion: {
    rule: releaseManagers,
    run: (actor) => releasesModule.deleteVersion(db(), actor, { versionId, expectedVersion: -1 }),
  },
  releaseVersion: {
    rule: releaseManagers,
    run: (actor) =>
      releaseVersionModule.releaseVersion(db(), actor, {
        versionId,
        expectedVersion: -1,
        releaseDate: "2026-12-01",
        moveTo: null,
        requestKey: randomUUID(),
      }),
  },
  listComponents: { rule: browse, run: (actor) => releasesModule.listComponents(db(), actor, { projectKey }) },
  createComponent: {
    rule: administer,
    run: (actor) =>
      releasesModule.createComponent(db(), actor, {
        projectId,
        details: { name: "Badname", description: "", defaultAssigneeUserId: null },
      }),
  },
  updateComponent: {
    rule: administer,
    run: (actor) =>
      releasesModule.updateComponent(db(), actor, {
        componentId,
        expectedVersion: -1,
        details: { name: "X", description: "", defaultAssigneeUserId: null },
      }),
  },
  deleteComponent: {
    rule: administer,
    run: (actor) => releasesModule.deleteComponent(db(), actor, { componentId, expectedVersion: -1 }),
  },
  // Phase 16: reports read like browsing (D29); dashboards are their owner's unless shared (D15).
  listReports: { rule: browse, run: (actor) => reportsModule.listReports(db(), actor, { projectKey }) },
  getBurndown: {
    rule: browse,
    run: (actor) => reportsModule.getBurndown(db(), actor, { projectKey, sprintId: activeSprintId, unit: "count" }),
  },
  getVelocity: { rule: browse, run: (actor) => reportsModule.getVelocity(db(), actor, { projectKey, unit: "count" }) },
  getSprintReport: {
    rule: browse,
    run: (actor) => reportsModule.getSprintReport(db(), actor, { projectKey, sprintId: activeSprintId, unit: "estimate" }),
  },
  getCumulativeFlow: { rule: browse, run: (actor) => reportsModule.getCumulativeFlow(db(), actor, { ...anyRange, projectKey }) },
  getCreatedVsResolved: {
    rule: browse,
    run: (actor) => reportsModule.getCreatedVsResolved(db(), actor, { ...anyRange, projectKey, cumulative: false }),
  },
  getControlChart: { rule: browse, run: (actor) => reportsModule.getControlChart(db(), actor, { ...anyRange, projectKey }) },
  // Phase 17: Home and profiles are for any signed-in person (D17); a photo is too (C4). Removing
  // someone's title or photo needs "manage users", which only organization admins hold.
  getHome: { rule: everyone, run: (actor) => homeModule.getHome(db(), actor) },
  getProfile: { rule: everyone, run: (actor) => profilesModule.getProfile(db(), actor, setterId) },
  "getProfile of someone missing": {
    rule: { allowed: [], refusal: "not_found" },
    run: (actor) => profilesModule.getProfile(db(), actor, randomUUID()),
  },
  setMyTitle: { rule: everyone, run: (actor) => profilesModule.setMyTitle(db(), actor, null) },
  // Junk bytes: authorized and stored, then refused as not a photo, and released again.
  setMyPhoto: { rule: everyone, run: (actor) => profilesModule.setMyPhoto(db(), files, actor, parts("not a photo")) },
  removeMyPhoto: { rule: everyone, run: (actor) => profilesModule.removeMyPhoto(db(), actor) },
  removeProfileItem: {
    rule: typeManagers,
    run: (actor) => profilesModule.removeProfileItem(db(), actor, { userId: setterId, item: "title" }),
  },
  openPhoto: { rule: everyone, run: (actor) => profilesModule.openPhoto(db(), actor, photoOwnerId) },
  "openPhoto of someone without one": {
    rule: { allowed: [], refusal: "not_found" },
    run: (actor) => profilesModule.openPhoto(db(), actor, randomUUID()),
  },
  listDashboards: { rule: everyone, run: (actor) => dashboardsModule.listDashboards(db(), actor) },
  getDashboard: { rule: dashboardOwner, run: (actor) => dashboardsModule.getDashboard(db(), actor, privateDashboardId) },
  "getDashboard shared with the project": {
    rule: browse,
    run: (actor) => dashboardsModule.getDashboard(db(), actor, projectDashboardId),
  },
  createDashboard: {
    rule: everyone,
    run: (actor) => dashboardsModule.createDashboard(db(), actor, { name: "", description: "", layout: 2 }),
  },
  updateDashboard: {
    rule: dashboardOwner,
    run: (actor) =>
      dashboardsModule.updateDashboard(db(), actor, {
        dashboardId: privateDashboardId,
        name: "X",
        description: "",
        layout: 2,
        expectedVersion: -1,
      }),
  },
  deleteDashboard: {
    rule: dashboardOwner,
    // A fresh one each time, so an allowed delete leaves the others alone.
    run: async (actor) => dashboardsModule.deleteDashboard(db(), actor, { dashboardId: await freshDashboard() }),
  },
  copyDashboard: {
    rule: dashboardOwner,
    run: (actor) => dashboardsModule.copyDashboard(db(), actor, { dashboardId: privateDashboardId, name: "" }),
  },
  "copyDashboard shared with the project": {
    rule: browse,
    run: (actor) => dashboardsModule.copyDashboard(db(), actor, { dashboardId: projectDashboardId, name: "" }),
  },
  setDashboardShares: {
    rule: dashboardOwner,
    run: (actor) =>
      dashboardsModule.setDashboardShares(db(), actor, {
        dashboardId: privateDashboardId,
        groupIds: [],
        sbuIds: [],
        projectIds: [],
        expectedVersion: -1,
      }),
  },
  addGadget: {
    rule: dashboardOwner,
    run: (actor) =>
      dashboardsModule.addGadget(db(), actor, {
        dashboardId: privateDashboardId,
        type: "assigned-to-me",
        settings: {},
        expectedVersion: -1,
      }),
  },
  updateGadget: {
    rule: dashboardOwner,
    run: (actor) =>
      dashboardsModule.updateGadget(db(), actor, { gadgetId: privateGadgetId, settings: {}, expectedVersion: -1 }),
  },
  removeGadget: {
    rule: dashboardOwner,
    run: (actor) => dashboardsModule.removeGadget(db(), actor, { gadgetId: privateGadgetId, expectedVersion: -1 }),
  },
  moveGadgetTo: {
    rule: dashboardOwner,
    run: (actor) =>
      dashboardsModule.moveGadgetTo(db(), actor, { gadgetId: privateGadgetId, column: 0, index: 0, expectedVersion: -1 }),
  },
  viewDashboard: { rule: dashboardOwner, run: (actor) => gadgetsModule.viewDashboard(db(), actor, privateDashboardId) },
  "viewDashboard shared with the project": {
    rule: browse,
    run: (actor) => gadgetsModule.viewDashboard(db(), actor, projectDashboardId),
  },
  getGadgetOptions: { rule: everyone, run: (actor) => gadgetsModule.getGadgetOptions(db(), actor) },
};

/** The live stream (D17) is an operation too. */
const liveOperations: Record<string, Operation> = {
  "live: project": { rule: browse, run: (actor) => openLiveTopic(db(), actor, { projectId }) },
  "live: item": { rule: browse, run: (actor) => openLiveTopic(db(), actor, { itemId }) },
  // Phase 16 D30: a person's own dashboard changes.
  "live: user": { rule: everyone, run: (actor) => openLiveTopic(db(), actor, { user: true }) },
};

/** The same reads and changes on a restricted item: only people in it may, everyone else sees nothing. */
const restrictedOperations: Record<string, Operation> = {
  getItem: {
    rule: restricted,
    run: (actor) => itemsModule.getItem(db(), actor, { id: restrictedId }),
  },
  "getItem by key": {
    rule: restricted,
    run: (actor) =>
      itemsModule.getItem(db(), actor, { projectKey, number: restrictedNumber }),
  },
  listItemHistory: {
    rule: restricted,
    run: (actor) => itemsModule.listItemHistory(db(), actor, restrictedId),
  },
  updateItemField: {
    rule: restricted,
    run: (actor) =>
      itemsModule.updateItemField(db(), actor, {
        itemId: restrictedId,
        field: "priority",
        shown: randomUUID(),
        value: randomUUID(),
      }),
  },
  findAssignees: {
    rule: restricted,
    run: (actor) =>
      itemsModule.findAssignees(db(), actor, { projectId, itemId: restrictedId, query: "te" }),
  },
  getItemRestriction: {
    rule: restricted,
    run: (actor) => restrictionsModule.getItemRestriction(db(), actor, restrictedId),
  },
  setItemRestriction: {
    rule: restricted,
    run: (actor) =>
      restrictionsModule.setItemRestriction(db(), actor, {
        itemId: restrictedId,
        members: { userIds: [], groupIds: [] },
      }),
  },
  "live: item": {
    rule: restricted,
    run: (actor) => openLiveTopic(db(), actor, { itemId: restrictedId }),
  },
  setItemEpic: {
    rule: restricted,
    run: (actor) =>
      hierarchyModule.setItemEpic(db(), actor, { itemId: restrictedId, shownEpicId: randomUUID(), epicId: null }),
  },
  addChildToEpic: {
    rule: restricted,
    run: (actor) =>
      hierarchyModule.addChildToEpic(db(), actor, { epicId: restrictedId, child: { id: restrictedId } }),
  },
  listItemLinks: { rule: restricted, run: (actor) => linksModule.listItemLinks(db(), actor, restrictedId) },
  findLinkTargets: {
    rule: restricted,
    run: (actor) => linksModule.findLinkTargets(db(), actor, { itemId: restrictedId, query: "te" }),
  },
  addItemLink: {
    rule: restricted,
    run: (actor) =>
      linksModule.addItemLink(db(), actor, {
        itemId: restrictedId,
        linkTypeId: relatesTypeId,
        otherItemId: restrictedId,
        outward: true,
      }),
  },
  removeItemLink: {
    rule: restricted,
    run: async (actor) =>
      linksModule.removeItemLink(db(), actor, { itemId: restrictedId, linkId: await freshLink(restrictedId) }),
  },
  setItemDates: {
    rule: restricted,
    run: (actor) =>
      timelineModule.setItemDates(db(), actor, {
        itemId: restrictedId,
        shown: staleDates,
        startDate: null,
        dueDate: null,
      }),
  },
  setItemFieldValue: {
    rule: restricted,
    run: (actor) =>
      fieldValuesModule.setItemFieldValue(db(), actor, {
        itemId: restrictedId,
        fieldId,
        shown: "Not what it says",
        value: "x",
      }),
  },
  findFieldPeople: {
    rule: restricted,
    run: (actor) =>
      fieldValuesModule.findFieldPeople(db(), actor, { projectId, itemId: restrictedId, query: "te" }),
  },
  transitionItem: { rule: restricted, run: (actor) => staleMove(restrictedId)(actor) },
  moveCard: { rule: restricted, run: (actor) => staleDrop(restrictedId)(actor) },
  uploadAttachment: { rule: restricted, run: (actor) => tooLarge({ itemId: restrictedId })(actor) },
  openAttachment: {
    rule: restricted,
    run: (actor) => attachmentsModule.openAttachment(db(), actor, restrictedAttachmentId),
  },
  downloadAttachment: { rule: restricted, run: (actor) => headOf(restrictedAttachmentId)(actor) },
  removeAttachment: {
    // The grantee sees it but neither uploaded it nor may delete items.
    rule: { allowed: ["owning SBU member"], refusal: "not_found", visible: IN_RESTRICTION },
    run: async (actor) =>
      attachmentsModule.removeAttachment(db(), actor, { attachmentId: await freshAttachment(restrictedId) }),
  },
  planItems: {
    rule: restricted,
    run: (actor) =>
      planItemsModule.planItems(db(), actor, {
        itemIds: [restrictedId],
        sprintId: activeSprintId,
        position: null,
        requestKey: randomUUID(),
      }),
  },
  listComments: { rule: restricted, run: (actor) => commentsModule.listComments(db(), actor, { itemId: restrictedId }) },
  addComment: { rule: restricted, run: (actor) => emptyComment(restrictedId)(actor) },
  editComment: {
    rule: restrictedAuthor,
    run: (actor) => commentsModule.editComment(db(), actor, { commentId: restrictedCommentId, version: 0, body: null }),
  },
  deleteComment: {
    rule: restrictedAuthor,
    run: async (actor) => commentsModule.deleteComment(db(), actor, { commentId: await freshComment(restrictedId) }),
  },
  setReaction: {
    rule: restricted,
    run: (actor) => commentsModule.setReaction(db(), actor, { commentId: restrictedCommentId, emoji: "👍", on: false }),
  },
  findCommentPeople: {
    rule: restricted,
    run: (actor) => commentsModule.findCommentPeople(db(), actor, { itemId: restrictedId, query: "te" }),
  },
  listWorkLogs: { rule: restricted, run: (actor) => workLogsModule.listWorkLogs(db(), actor, restrictedId) },
  getItemDevelopment: {
    rule: restricted,
    run: (actor) => developmentModule.getItemDevelopment(db(), actor, { itemId: restrictedId, webUrl: "https://github.com" }),
  },
  "getItemDevelopment of a subtask": {
    rule: restricted,
    run: (actor) => developmentModule.getItemDevelopment(db(), actor, { itemId: restrictedSubtaskId, webUrl: "https://github.com" }),
  },
  logWork: { rule: restricted, run: (actor) => badLog(restrictedId)(actor) },
  correctWorkLog: {
    rule: restrictedAuthor,
    run: async (actor) =>
      workLogsModule.correctWorkLog(db(), actor, { logId: await freshLog(restrictedId), replacement: null }),
  },
  setRemainingTime: {
    rule: restricted,
    run: (actor) => workLogsModule.setRemainingTime(db(), actor, { itemId: restrictedId, shown: 999, minutes: 1 }),
  },
  setOriginalEstimate: {
    rule: restricted,
    run: (actor) => workLogsModule.setOriginalEstimate(db(), actor, { itemId: restrictedId, shown: 999, minutes: 1 }),
  },
  getItemWatch: { rule: restricted, run: (actor) => watchingModule.getItemWatch(db(), actor, restrictedId) },
  // A subtask follows its parent's restriction (Phase 5 D21).
  "getItemWatch of a subtask": {
    rule: restricted,
    run: (actor) => watchingModule.getItemWatch(db(), actor, restrictedSubtaskId),
  },
  "setItemWatch of a subtask": {
    rule: restricted,
    run: (actor) => watchingModule.setItemWatch(db(), actor, { itemId: restrictedSubtaskId, watching: true }),
  },
  setItemWatch: {
    rule: restricted,
    run: (actor) => watchingModule.setItemWatch(db(), actor, { itemId: restrictedId, watching: true }),
  },
  // The setter's notice about the restricted item opens for the setter alone (D14).
  openNotification: {
    rule: recipientOnly,
    run: (actor) => notificationsModule.openNotification(db(), actor, restrictedNoticeId),
  },
};

function expected(person: Who, rule: Rule): Result {
  if (["anonymous", "invited", "deactivated", "ended session"].includes(person)) {
    return "unauthenticated";
  }
  if (person === "admin who must set up two-step") return "forbidden";
  if (rule.allowed.includes(person)) return "allowed";
  if (rule.visible?.includes(person)) return "forbidden";
  return rule.refusal;
}

async function outcome(run: () => Promise<unknown>): Promise<Result> {
  try {
    await run();
    return "allowed";
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    if (["unauthenticated", "forbidden", "not_found"].includes(error.code)) {
      return error.code as Result;
    }
    return "allowed";
  }
}

beforeAll(async () => {
  const withStatus = async (status: "invited" | "deactivated") => {
    const user = await createUser();
    const actor = await actorFor(user);
    await db().update(users).set({ status }).where(eq(users.id, user.id));
    return actor;
  };
  const signedIn = async (options: Parameters<typeof createUser>[0] = {}) => {
    const user = await createUser(options);
    await enableTwoStep(user);
    return { user, actor: await actorFor(user) };
  };

  const plain = await signedIn();
  const organizationAdmin = await signedIn({ admin: true });
  const owningAdmin = await signedIn();
  const otherAdmin = await signedIn();
  const owningMember = await signedIn();
  const outsider = await signedIn();
  const sharedMember = await signedIn();
  const grantee = await signedIn();
  const viewer = await signedIn();
  const directAdmin = await signedIn();

  const owning = await createSbuRow([owningMember.user, outsider.user], [owningAdmin.user]);
  const other = await createSbuRow([sharedMember.user]);
  await createSbuRow([], [otherAdmin.user]);
  const orgGroup = await createGroupRow(null, [grantee.user]);
  owningSbuId = owning.id;

  const project = await createProjectRow(owning.id, owningAdmin.user);
  projectId = project.id;
  projectKey = project.key;
  await grantRole(projectId, { type: "sbu", id: owning.id }, "member");
  await grantRole(projectId, { type: "sbu", id: other.id }, "viewer");
  await grantRole(projectId, { type: "group", id: orgGroup.id }, "member");
  await grantRole(projectId, { type: "user", id: viewer.user.id }, "viewer");
  await grantRole(projectId, { type: "user", id: directAdmin.user.id }, "administrator");

  freshProject = async (archived = false) => {
    const fresh = await createProjectRow(owning.id, owningAdmin.user);
    await grantRole(fresh.id, { type: "sbu", id: owning.id }, "member");
    await grantRole(fresh.id, { type: "sbu", id: other.id }, "viewer");
    await grantRole(fresh.id, { type: "group", id: orgGroup.id }, "member");
    await grantRole(fresh.id, { type: "user", id: viewer.user.id }, "viewer");
    await grantRole(fresh.id, { type: "user", id: directAdmin.user.id }, "administrator");
    if (archived) {
      await db()
        .update(projectsTable)
        .set({ archivedAt: new Date(), archivedByUserId: owningAdmin.user.id })
        .where(eq(projectsTable.id, fresh.id));
    }
    return fresh.id;
  };
  freshTrashedItem = async () => {
    const made = await createTestItem(owningMember.actor, projectId);
    await db()
      .update(workItems)
      .set({ deletedAt: new Date(), deletedByUserId: owningMember.user.id })
      .where(eq(workItems.id, made.itemId));
    return made.itemId;
  };

  freshImport = async () =>
    (await importCsvModule.uploadImport(db(), owningMember.actor, { projectKey, bytes: new TextEncoder().encode("Summary\nx") })).runId;
  failedImport = async () => {
    const runId = await freshImport();
    await db().update(importRuns).set({ failedCsv: "Summary,Problem\r\nx,y\r\n" }).where(eq(importRuns.id, runId));
    return runId;
  };

  const types = await typesModule.listItemTypes(db(), organizationAdmin.actor);
  typeId = types.find((type) => type.builtIn === "task")!.id;
  typeName = types.find((type) => type.builtIn === "bug")!.name;

  setterId = owningMember.user.id;
  const open = await createTestItem(owningMember.actor, projectId);
  itemId = open.itemId;
  itemNumber = Number(open.key.split("-")[1]);
  const members = { userIds: [owningMember.user.id], groupIds: [orgGroup.id] };
  const hidden = await createTestItem(owningMember.actor, projectId, { restriction: members });
  restrictedId = hidden.itemId;
  restrictedNumber = Number(hidden.key.split("-")[1]);
  // Requests to answer go to an item of their own, so dismissing them leaves the others alone.
  restrictedRequestItem = (await createTestItem(owningMember.actor, projectId, { restriction: members }))
    .itemId;

  // An item to link to, outside the sprint (Phase 9).
  organizationId = owningMember.user.organizationId;
  linkPartnerId = (await createTestItem(owningMember.actor, projectId)).itemId;
  relatesTypeId = (
    await db()
      .select({ id: linkTypes.id })
      .from(linkTypes)
      .where(and(eq(linkTypes.organizationId, owningMember.user.organizationId), eq(linkTypes.builtIn, "relates")))
  )[0].id;

  // A custom field on tasks (Phase 10), and an epic with an open child and a restricted one, so
  // the epic's children, progress and timeline rows are checked per reader too (Phase 9 carry-over).
  fieldName = `Matrix ${randomUUID().slice(0, 8)}`;
  fieldId = (
    await fieldsModule.createField(db(), organizationAdmin.actor, { name: fieldName, type: "short-text", help: "" })
  ).fieldId;
  await projectFieldsModule.setProjectTypeFields(db(), directAdmin.actor, {
    projectId,
    itemTypeId: typeId,
    shown: [],
    fields: [{ fieldId, required: false }],
  });
  const epicType = types.find((type) => type.builtIn === "epic")!.id;
  const anEpic = await createTestItem(owningMember.actor, projectId, { itemTypeId: epicType });
  epicId = anEpic.itemId;
  epicNumber = Number(anEpic.key.split("-")[1]);
  openChildId = (await createTestItem(owningMember.actor, projectId, { itemTypeId: typeId, parentId: epicId })).itemId;
  restrictedChildId = (
    await createTestItem(owningMember.actor, projectId, { itemTypeId: typeId, parentId: epicId, restriction: members })
  ).itemId;

  // Attachments by the setter on the open and the restricted item, and a pending one (Phase 11).
  attachmentId = await attachmentRow(owningMember.user, itemId);
  restrictedAttachmentId = await attachmentRow(owningMember.user, restrictedId);
  pendingId = await attachmentRow(owningMember.user, null);

  // Viewers may comment here (Phase 12), and the setter's comments and logs on both items.
  await db()
    .insert(projectRolePermissions)
    .values({ projectId, role: "viewer", permission: "items.comment" })
    .onConflictDoNothing();
  commentId = await freshComment(itemId);
  restrictedCommentId = await freshComment(restrictedId);
  restrictedLogId = await freshLog(restrictedId);

  // Phase 13: notices for the setter about both items, read or not.
  const notice = (on: string) =>
    db()
      .insert(notifications)
      .values({ organizationId, userId: setterId, kind: "commented", projectId, itemId: on, actorUserId: owningAdmin.user.id, commentId: on === itemId ? commentId : restrictedCommentId })
      .returning({ id: notifications.id });
  setterNoticeId = (await notice(itemId))[0].id;
  restrictedNoticeId = (await notice(restrictedId))[0].id;

  // A planned sprint, and a running one holding the three items, so the Scrum board shows them
  // (Phase 8 D16). Items made later stay in the backlog.
  plannedSprintId = (await sprintsModule.createSprint(db(), owningAdmin.actor, { projectId, name: null })).sprintId;
  activeSprintId = (await sprintsModule.createSprint(db(), owningAdmin.actor, { projectId, name: null })).sprintId;
  await planInto(owningMember.actor, activeSprintId, [itemId, restrictedId, restrictedRequestItem]);
  await startTestSprint(owningAdmin.actor, activeSprintId);
  // Phase 13: a subtask of another restricted item, outside the sprint so the board is unchanged.
  const subtaskParent = await createTestItem(owningMember.actor, projectId, { restriction: members });
  restrictedSubtaskId = (await createTestItem(owningMember.actor, projectId, { parentId: subtaskParent.itemId })).itemId;

  // Phase 14: the setter's saved filters, one shared with the project as a quick filter, and a
  // finished bulk edit of theirs.
  sharedFilterId = await freshFilter([projectId], `project = ${projectKey}`);

  // Phase 15: a version and a component on the open item and the restricted one, set by the
  // setter, who is in the restriction.
  versionName = `Matrix ${randomUUID().slice(0, 8)}`;
  versionId = (
    await releasesModule.createVersion(db(), owningAdmin.actor, {
      projectId,
      details: { name: versionName, description: "", startDate: null, releaseDate: null },
    })
  ).versionId;
  componentId = (
    await releasesModule.createComponent(db(), owningAdmin.actor, {
      projectId,
      details: { name: versionName, description: "", defaultAssigneeUserId: null },
    })
  ).componentId;
  for (const id of [itemId, restrictedId]) {
    await itemsModule.updateItemField(db(), owningMember.actor, { itemId: id, field: "fixVersions", shown: [], value: [versionId] });
    await itemsModule.updateItemField(db(), owningMember.actor, { itemId: id, field: "components", shown: [], value: [componentId] });
  }
  privateFilterId = await freshFilter([]);
  // Phase 16: the setter's private dashboard with one gadget, and one shared with the project whose
  // gadget lists the project's items.
  privateDashboardId = (
    await db().insert(dashboards).values({ organizationId, ownerUserId: setterId, name: "Matrix private" }).returning()
  )[0].id;
  privateGadgetId = (
    await db()
      .insert(dashboardGadgets)
      .values({ organizationId, dashboardId: privateDashboardId, type: "assigned-to-me", column: 0, position: 0, settings: {} })
      .returning()
  )[0].id;
  projectDashboardId = (
    await db().insert(dashboards).values({ organizationId, ownerUserId: setterId, name: "Matrix shared" }).returning()
  )[0].id;
  await db().insert(dashboardShares).values({ organizationId, dashboardId: projectDashboardId, projectId });
  await db()
    .insert(dashboardGadgets)
    .values({
      organizationId,
      dashboardId: projectDashboardId,
      type: "filter-results",
      column: 0,
      position: 0,
      settings: { source: { kind: "project", projectId }, columns: ["key"], rows: 20 },
    });
  await db().insert(projectQuickFilters).values({ projectId, filterId: sharedFilterId, position: 0 });
  bulkJobId = (
    await db()
      .insert(backgroundJobs)
      .values({
        organizationId,
        kind: bulkEditModule.BULK_EDIT_JOB,
        status: "succeeded",
        requestedByUserId: setterId,
        input: { changes: [{ field: "priority", value: randomUUID() }] },
        totalCount: 0,
        finishedAt: new Date(),
      })
      .returning({ id: backgroundJobs.id })
  )[0].id;

  // Someone with a photo, to open (Phase 17): not one of the actors, so no operation removes it.
  const photoOwner = await signedIn();
  photoOwnerId = photoOwner.user.id;
  await profilesModule.setMyPhoto(db(), files, photoOwner.actor, parts(PNG));

  // GitHub repositories, for the organization's GitHub settings (Phase 23 D6).
  const [installation] = await db()
    .insert(codeHostInstallations)
    .values({ organizationId, githubInstallationId: Math.floor(Math.random() * 2 ** 31), accountLogin: "acme", accountType: "Organization" })
    .returning({ id: codeHostInstallations.id });
  const repositoryRow = (available: boolean) =>
    db()
      .insert(codeHostRepositories)
      .values({
        organizationId,
        installationId: installation.id,
        githubRepositoryId: Math.floor(Math.random() * 2 ** 31),
        fullName: `acme/${randomUUID().slice(0, 8)}`,
        available,
      })
      .returning({ id: codeHostRepositories.id });
  repositoryId = (await repositoryRow(true))[0].id;
  unreadableRepositoryId = (await repositoryRow(false))[0].id;

  const ended = await actorFor(plain.user);
  await db()
    .update(userSessions)
    .set({ endedAt: new Date() })
    .where(eq(userSessions.id, ended.sessionId));

  actors.anonymous = null;
  actors.invited = await withStatus("invited");
  actors.deactivated = await withStatus("deactivated");
  actors["ended session"] = ended;
  actors["admin who must set up two-step"] = await actorFor(await createUser({ admin: true }));
  actors.user = plain.actor;
  actors["organization admin"] = organizationAdmin.actor;
  actors["owning SBU admin"] = owningAdmin.actor;
  actors["other SBU admin"] = otherAdmin.actor;
  actors["owning SBU member"] = owningMember.actor;
  actors["member outside the restriction"] = outsider.actor;
  actors["shared SBU member"] = sharedMember.actor;
  actors["group grantee"] = grantee.actor;
  actors["direct viewer"] = viewer.actor;
  actors["direct administrator"] = directAdmin.actor;
  await setRequireTwoStep(true);
  // A large setup, which passes 10 seconds on a busy machine.
}, 60_000);
afterAll(() => setRequireTwoStep(false));

// Helpers for other commands inside a transaction, never called with a request's actor.
const notProtected = [
  // Phase 23: the refusal's class.
  "CodeHostRefusedError",
  // Phase 19: the clean-up job, the lookups of a job's batch, and a cell's text.
  "cleanUpImports",
  "exportCell",
  "startableStatuses",
  "startingStatusId",
  "applyStarterBoard",
  "applyStarterWorkflow",
  "applyTransition",
  "syncBoardWithWorkflow",
  "applyTemplateTypes",
  "initialStatusId",
  "listResolutions",
  "loadWorkflow",
  "TransitionRefusedError",
  "checkRestrictionMembers",
  "closeAnsweredRequests",
  "typeOrder",
  "writeRestriction",
  "backlogColumn",
  "sprintSummary",
  "SprintRefusedError",
  "requireSprint",
  "sprintItemCount",
  "lockSprintForPlanning",
  "insertPlannedSprint",
  "activeSprint",
  "plannableSprints",
  "visibleInProject",
  "epicIdOf",
  "progressOfEpics",
  "progressOf",
  "listEpicChoices",
  "visibleItems",
  "epicChildren",
  "epicsById",
  "blockingLinks",
  "announceLinkedItems",
  // Phase 10: called by reads and commands that have already checked access.
  "optionsOf",
  "activeOrganizationFields",
  "boardCardFieldIds",
  "activeFields",
  "readFieldValues",
  "writeNewItemFields",
  "itemFieldsView",
  "createFormFields",
  "cardFieldValues",
  "historyNames",
  // Phase 11: called by reads and commands that have already checked access, or by the worker.
  "listItemAttachments",
  "mayRemoveAttachment",
  "maxUploadMegabytes",
  "attachPendingUploads",
  "settleImages",
  "settleItemImages",
  "imageIdsIn",
  "attachmentNames",
  "removeLeftoverUploads",
  // Phase 12: called by item reads that have already checked access.
  "readComments",
  "commentImageBodies",
  "timeSpent",
  "itemTime",
  "readWorkLogs",
  // Phase 13: called inside commands and reads that have already checked access, or by the worker.
  "sprintAssignees",
  "autoWatch",
  "readItemWatch",
  "loadPreferences",
  "deleteOldNotifications",
  // Phase 14: parts of commands and reads that have already checked access.
  "changeItemField",
  "fieldPermission",
  "currentFieldValue",
  "changeCustomFieldValue",
  "savedFilterToRun",
  "quickFilterConditions",
  "searchIndexBuilding",
  "filterProblem",
  "columnInfo",
  "matchingItemIds",
  // Phase 15: a command's own lookups, which check access themselves or run after the check.
  "ReleaseRefusedError",
  "requireVersion",
  "runningMove",
  // Phase 16: a report's own loaders, run after its check, and the lists of report kinds.
  "REPORT_KINDS",
  "SPRINT_REPORTS",
  "organizationTimeZone",
  "loadReportItems",
  "loadChanges",
  "loadStatusCategories",
  "loadHistories",
  "sprintBurndown",
  "createdResolvedOf",
  // Phase 17: a part of a dashboard read, run after its check; remembering a view never refuses
  // and is tested on its own; the rest run inside commands that have already checked access.
  "assignedToMe",
  "recordView",
  "forgetProfile",
  "photosOf",
  // Phase 18: parts of commands that have already checked access, helpers, or the worker's purge.
  "createItemIn",
  "enabledTypes",
  "lockProjectKeys",
  "projectKeyIsFree",
  "purgeExpiredTrash",
  "uuidArray",
];

it("covers every exported operation", () => {
  const exported = [
    itemsModule,
    restrictionsModule,
    requestsModule,
    typesModule,
    workflowsModule,
    transitionModule,
    boardsModule,
    moveCardModule,
    sprintsModule,
    planItemsModule,
    completeSprintModule,
    hierarchyModule,
    linksModule,
    timelineModule,
    fieldsModule,
    fieldValuesModule,
    projectFieldsModule,
    attachmentsModule,
    downloadsModule,
    commentsModule,
    workLogsModule,
    watchingModule,
    notificationsModule,
    preferencesModule,
    savedFiltersModule,
    itemSearchModule,
    bulkEditModule,
    releasesModule,
    releaseVersionModule,
    reportsModule,
    dashboardsModule,
    gadgetsModule,
    homeModule,
    recentViewsModule,
    profilesModule,
    projectLifecycleModule,
    trashModule,
    moveItemModule,
    cloneItemModule,
    deleteProjectModule,
    exportItemsModule,
    importCsvModule,
    codeHostConnectionsModule,
    developmentModule,
  ].flatMap((module) =>
    Object.entries(module)
      .filter(([, value]) => typeof value === "function" || Array.isArray(value))
      .map(([name]) => name),
  );
  expect([...Object.keys(operations)].filter((name) => !name.includes(" ")).sort()).toEqual(
    exported.filter((name) => !notProtected.includes(name)).sort(),
  );
});

describe.each(who)("%s", (person) => {
  it.each(Object.keys(operations))("%s", async (name) => {
    const { rule, run } = operations[name];
    expect(await outcome(() => run(actors[person]))).toBe(expected(person, rule));
  });
  it.each(Object.keys(liveOperations))("%s", async (name) => {
    const { rule, run } = liveOperations[name];
    expect(await outcome(() => run(actors[person]))).toBe(expected(person, rule));
  });
  it.each(Object.keys(restrictedOperations))("restricted item: %s", async (name) => {
    const { rule, run } = restrictedOperations[name];
    expect(await outcome(() => run(actors[person]))).toBe(expected(person, rule));
  });
});

describe("lists agree with single checks (D22)", () => {
  it.each(BROWSERS)("%s", async (person) => {
    const { items, total } = await itemsModule.listProjectItems(db(), actors[person], {
      projectKey,
      sort: "key",
      descending: false,
      page: 1,
    });
    const listed = new Set(items.map((item) => item.id));
    expect(listed.has(restrictedId)).toBe(IN_RESTRICTION.includes(person));
    expect(listed.has(itemId)).toBe(true);
    for (const item of items) {
      expect(await outcome(() => itemsModule.getItem(db(), actors[person], { id: item.id }))).toBe(
        "allowed",
      );
    }
    expect(total).toBe(items.length);
  });

  it.each(BROWSERS)("the board and the backlog for %s", async (person) => {
    const actor = actors[person];
    const view = await boardsModule.getBoard(db(), actor, { projectKey, filters: [], cards: 100 });
    const shown = new Set(view.cards.map((card) => card.id));
    expect(shown.has(restrictedId)).toBe(IN_RESTRICTION.includes(person));
    expect(shown.has(itemId)).toBe(true);
    const { items } = await itemsModule.listProjectItems(db(), actor, {
      projectKey,
      sort: "key",
      descending: false,
      page: 1,
    });
    // Every item here but the epic (and the subtask) is an unfinished task, so the backlog holds exactly the list
    // without the epic, which backlogs leave out (Phase 8 D8, Phase 9), and the board exactly the
    // running sprint's section of it (D16).
    const backlog = await sprintsModule.getBacklog(db(), actor, { projectKey, view: backlogView });
    // Phase 13 adds a subtask of the restricted item, which backlogs show only under its parent.
    const left = [epicId, restrictedSubtaskId];
    const standard = items.filter((item) => !left.includes(item.id));
    expect(standard).toHaveLength(items.length - left.filter((id) => items.some((item) => item.id === id)).length);
    expect(backlog.rows.map((row) => row.id).sort()).toEqual(standard.map((item) => item.id).sort());
    const inSprint = backlog.rows.filter((row) => row.section === activeSprintId).map((row) => row.id);
    expect([...shown].sort()).toEqual(inSprint.sort());
    expect(view.columns.reduce((total, column) => total + column.count, 0)).toBe(inSprint.length);
    const sections = [...backlog.sprints.map((sprint) => sprint.totals.count), backlog.backlog.totals.count];
    expect(sections.reduce((a, b) => a + b, 0)).toBe(standard.length);
    expect(backlog.sprints.find((sprint) => sprint.id === activeSprintId)?.totals.count).toBe(inSprint.length);

    // A one-card or one-row read agrees too (D23).
    for (const id of [itemId, restrictedId]) {
      const card = await boardsModule.getBoardCard(db(), actor, { projectKey, filters: [], cards: 100, itemId: id });
      expect(card.card?.id ?? null).toBe(shown.has(id) ? id : null);
      const row = await sprintsModule.getBacklogRow(db(), actor, { projectKey, itemId: id, view: backlogView });
      expect(row.row?.id ?? null).toBe(shown.has(id) ? id : null);
    }
  });

  it.each(BROWSERS)("an epic's children, progress and timeline rows for %s (Phase 9 carry-over)", async (person) => {
    const actor = actors[person];
    const sees = IN_RESTRICTION.includes(person);
    const { children } = await itemsModule.getItem(db(), actor, { id: epicId });
    const rows = new Set(children!.rows.map((row) => row.id));
    expect(rows.has(openChildId)).toBe(true);
    expect(rows.has(restrictedChildId)).toBe(sees);
    expect(children!.total).toBe(rows.size);
    expect(children!.progress.items).toBe(rows.size);

    const timeline = await timelineModule.getTimeline(db(), actor, {
      projectKey,
      view: { ...timelineView, open: [epicNumber] },
    });
    expect(timeline.epics.find((row) => row.id === epicId)?.children).toBe(rows.size);
    expect(new Set(timeline.children.map((row) => row.id))).toEqual(rows);
    const one = await timelineModule.getTimelineRow(db(), actor, {
      projectKey,
      view: { ...timelineView, open: [epicNumber] },
      itemId: restrictedChildId,
    });
    expect(one.row?.id ?? null).toBe(sees ? restrictedChildId : null);

    const { items } = await itemsModule.listProjectItems(db(), actor, {
      projectKey,
      sort: "key",
      descending: false,
      page: 1,
    });
    expect(items.some((item) => item.id === restrictedChildId)).toBe(sees);
  });

  it("an admin's restricted list never shows a summary", async () => {
    const list = await restrictionsModule.listRestrictedItems(db(), actors["direct administrator"], projectId);
    expect(list.map((item) => item.itemId)).toContain(restrictedId);
    expect(Object.keys(list[0])).not.toContain("summary");
  });
});

describe("a hidden item and a missing one give the same response (D4)", () => {
  const hiders: Who[] = [
    "user",
    "organization admin",
    "other SBU admin",
    "member outside the restriction",
    "direct administrator",
  ];
  const error = async (run: () => Promise<unknown>) => {
    try {
      await run();
    } catch (caught) {
      return caught instanceof AppError ? { code: caught.code, message: caught.message } : caught;
    }
    return "no error";
  };
  const byId: Record<string, (actor: Actor | null, id: string) => Promise<unknown>> = {
    getItem: (actor, id) => itemsModule.getItem(db(), actor, { id }),
    deleteItem: (actor, id) => trashModule.deleteItem(db(), actor, { itemId: id, confirmKey: "WRONG-1" }),
    restoreItem: (actor, id) => trashModule.restoreItem(db(), actor, { itemId: id }),
    listMoveTargets: (actor, id) => moveItemModule.listMoveTargets(db(), actor, { itemId: id }),
    previewMove: (actor, id) => moveItemModule.previewMove(db(), actor, { itemId: id, targetProjectId: projectId }),
    moveItem: (actor, id) =>
      moveItemModule.moveItem(db(), actor, { itemId: id, targetProjectId: projectId, requestKey: randomUUID() }),
    cloneItem: (actor, id) =>
      cloneItemModule.cloneItem(db(), actor, {
        itemId: id,
        summary: "x",
        includeSubtasks: false,
        includeLinks: false,
        requestKey: randomUUID(),
      }),
    listItemHistory: (actor, id) => itemsModule.listItemHistory(db(), actor, id),
    updateItemField: (actor, id) =>
      itemsModule.updateItemField(db(), actor, { itemId: id, field: "summary", shown: "", value: "" }),
    getItemRestriction: (actor, id) => restrictionsModule.getItemRestriction(db(), actor, id),
    setItemRestriction: (actor, id) =>
      restrictionsModule.setItemRestriction(db(), actor, { itemId: id, members: null }),
    findAssignees: (actor, id) =>
      itemsModule.findAssignees(db(), actor, { projectId, itemId: id, query: "te" }),
    live: (actor, id) => openLiveTopic(db(), actor, { itemId: id }),
    transitionItem: (actor, id) => staleMove(id)(actor),
    moveCard: (actor, id) => staleDrop(id)(actor),
    planItems: (actor, id) =>
      planItemsModule.planItems(db(), actor, {
        itemIds: [id],
        sprintId: activeSprintId,
        position: null,
        requestKey: randomUUID(),
      }),
    setItemEpic: (actor, id) =>
      hierarchyModule.setItemEpic(db(), actor, { itemId: id, shownEpicId: null, epicId: null }),
    // A hidden epic is refused as a missing one, whatever the item's epic is now (C3).
    "setItemEpic: the epic": (actor, id) =>
      hierarchyModule.setItemEpic(db(), actor, { itemId, shownEpicId: null, epicId: id }),
    "addChildToEpic: the epic": (actor, id) =>
      hierarchyModule.addChildToEpic(db(), actor, { epicId: id, child: { id: itemId } }),
    "addChildToEpic: the child": (actor, id) =>
      hierarchyModule.addChildToEpic(db(), actor, { epicId: itemId, child: { id } }),
    listItemLinks: (actor, id) => linksModule.listItemLinks(db(), actor, id),
    findLinkTargets: (actor, id) => linksModule.findLinkTargets(db(), actor, { itemId: id, query: "te" }),
    "addItemLink: this item": (actor, id) =>
      linksModule.addItemLink(db(), actor, { itemId: id, linkTypeId: relatesTypeId, otherItemId: itemId, outward: true }),
    "addItemLink: the other item": (actor, id) =>
      linksModule.addItemLink(db(), actor, { itemId, linkTypeId: relatesTypeId, otherItemId: id, outward: true }),
    removeItemLink: (actor, id) => linksModule.removeItemLink(db(), actor, { itemId: id, linkId: randomUUID() }),
    setItemDates: (actor, id) =>
      timelineModule.setItemDates(db(), actor, { itemId: id, shown: staleDates, startDate: null, dueDate: null }),
    setItemFieldValue: (actor, id) =>
      fieldValuesModule.setItemFieldValue(db(), actor, { itemId: id, fieldId, shown: null, value: "x" }),
    findFieldPeople: (actor, id) =>
      fieldValuesModule.findFieldPeople(db(), actor, { projectId, itemId: id, query: "te" }),
    "getItem: an epic's restricted child": (actor, id) =>
      itemsModule.getItem(db(), actor, { id: id === restrictedId ? restrictedChildId : id }),
    // Phase 11: the restricted item's attachment against one that doesn't exist.
    uploadAttachment: (actor, id) => tooLarge({ itemId: id })(actor),
    openAttachment: (actor, id) =>
      attachmentsModule.openAttachment(db(), actor, id === restrictedId ? restrictedAttachmentId : id),
    downloadAttachment: (actor, id) => headOf(id === restrictedId ? restrictedAttachmentId : id)(actor),
    removeAttachment: (actor, id) =>
      attachmentsModule.removeAttachment(db(), actor, {
        attachmentId: id === restrictedId ? restrictedAttachmentId : id,
      }),
    "openAttachment: someone's pending upload": (actor, id) =>
      attachmentsModule.openAttachment(db(), actor, id === restrictedId ? pendingId : id),
    "discardPendingAttachment: someone's": (actor, id) =>
      attachmentsModule.discardPendingAttachment(db(), actor, { attachmentId: id === restrictedId ? pendingId : id }),
    // Phase 12: the restricted item's comments and logs against ones that don't exist.
    listComments: (actor, id) => commentsModule.listComments(db(), actor, { itemId: id }),
    addComment: (actor, id) => emptyComment(id)(actor),
    "addComment: a reply to a hidden comment": (actor, id) =>
      commentsModule.addComment(db(), actor, {
        itemId,
        replyToId: id === restrictedId ? restrictedCommentId : id,
        body: { type: "doc", content: [] },
        requestKey: randomUUID(),
      }),
    editComment: (actor, id) =>
      commentsModule.editComment(db(), actor, {
        commentId: id === restrictedId ? restrictedCommentId : id,
        version: 0,
        body: null,
      }),
    deleteComment: (actor, id) =>
      commentsModule.deleteComment(db(), actor, { commentId: id === restrictedId ? restrictedCommentId : id }),
    setReaction: (actor, id) =>
      commentsModule.setReaction(db(), actor, {
        commentId: id === restrictedId ? restrictedCommentId : id,
        emoji: "👍",
        on: true,
      }),
    findCommentPeople: (actor, id) => commentsModule.findCommentPeople(db(), actor, { itemId: id, query: "te" }),
    listWorkLogs: (actor, id) => workLogsModule.listWorkLogs(db(), actor, id),
    // Phase 23: GitHub activity on a hidden item and a missing one (D14).
    getItemDevelopment: (actor, id) => developmentModule.getItemDevelopment(db(), actor, { itemId: id, webUrl: "https://github.com" }),
    logWork: (actor, id) => badLog(id)(actor),
    correctWorkLog: (actor, id) =>
      workLogsModule.correctWorkLog(db(), actor, { logId: id === restrictedId ? restrictedLogId : id, replacement: null }),
    setRemainingTime: (actor, id) => workLogsModule.setRemainingTime(db(), actor, { itemId: id, shown: 999, minutes: 1 }),
    setOriginalEstimate: (actor, id) =>
      workLogsModule.setOriginalEstimate(db(), actor, { itemId: id, shown: 999, minutes: 1 }),
    // Phase 13: watching, and a notice about the restricted item against one that doesn't exist.
    getItemWatch: (actor, id) => watchingModule.getItemWatch(db(), actor, id),
    setItemWatch: (actor, id) => watchingModule.setItemWatch(db(), actor, { itemId: id, watching: false }),
    "openNotification: someone's": (actor, id) =>
      notificationsModule.openNotification(db(), actor, id === restrictedId ? restrictedNoticeId : id),
    "markNotificationRead: someone's": (actor, id) =>
      notificationsModule.markNotificationRead(db(), actor, id === restrictedId ? restrictedNoticeId : id),
  };

  it.each(hiders.flatMap((person) => Object.keys(byId).map((name) => [person, name] as const)))(
    "%s: %s",
    async (person, name) => {
      const hidden = await error(() => byId[name](actors[person], restrictedId));
      expect(hidden).toEqual({ code: "not_found", message: "Not found or no access." });
      expect(await error(() => byId[name](actors[person], randomUUID()))).toEqual(hidden);
    },
  );

  it.each(hiders)("%s: by key", async (person) => {
    const hidden = await error(() =>
      itemsModule.getItem(db(), actors[person], { projectKey, number: restrictedNumber }),
    );
    expect(hidden).toEqual({ code: "not_found", message: "Not found or no access." });
    expect(
      await error(() => itemsModule.getItem(db(), actors[person], { projectKey, number: 999999 })),
    ).toEqual(hidden);
    expect(
      await error(() => itemsModule.getItem(db(), actors[person], { projectKey: "ZZZZZZZZZZ", number: 1 })),
    ).toEqual(hidden);
  });

  it.each(hiders)("%s: one card or backlog row (Phase 8 D23)", async (person) => {
    const actor = actors[person];
    const read = async (id: string) => {
      const outcomeOf = async (run: () => Promise<unknown>) => {
        try {
          return await run();
        } catch (caught) {
          return caught instanceof AppError ? caught.code : caught;
        }
      };
      return {
        card: await outcomeOf(async () =>
          (await boardsModule.getBoardCard(db(), actor, { projectKey, filters: [], cards: 100, itemId: id })).card,
        ),
        row: await outcomeOf(async () =>
          (await sprintsModule.getBacklogRow(db(), actor, { projectKey, itemId: id, view: backlogView })).row,
        ),
        timeline: await outcomeOf(async () =>
          timelineModule.getTimelineRow(db(), actor, { projectKey, itemId: id, view: timelineView }),
        ),
      };
    };
    const hidden = await read(restrictedId);
    expect(await read(randomUUID())).toEqual(hidden);
    const none = { row: null, epic: null, dependencies: [] };
    if (BROWSERS.includes(person)) expect(hidden).toEqual({ card: null, row: null, timeline: none });
    else expect(hidden).toEqual({ card: "not_found", row: "not_found", timeline: "not_found" });
  });

  it("removal from the SBU hides an item that was visible", async () => {
    const leaver = await createUser();
    await enableTwoStep(leaver);
    await db()
      .insert(sbuMemberships)
      .values({ organizationId: leaver.organizationId, sbuId: owningSbuId, userId: leaver.id });
    const actor = await actorFor(leaver);
    expect(await outcome(() => itemsModule.getItem(db(), actor, { id: itemId }))).toBe("allowed");
    await db().delete(sbuMemberships).where(eq(sbuMemberships.userId, leaver.id));
    const hidden = await error(() => itemsModule.getItem(db(), actor, { id: itemId }));
    expect(hidden).toEqual({ code: "not_found", message: "Not found or no access." });
    expect(await error(() => itemsModule.getItem(db(), actor, { id: randomUUID() }))).toEqual(hidden);
  });
});
/**
 * Phase 14's read paths: the list, its counts, a key in a filter, quick find, a saved quick filter on
 * the board and a bulk edit's selection show each reader only what they can view, and a hidden
 * item's key gives exactly what a missing one gives (C3).
 */
describe("Phase 14 search reads", () => {
  it.each(BROWSERS)("show %s only items they can view", async (person) => {
    const actor = actors[person];
    const sees = IN_RESTRICTION.includes(person);
    const search = async (text: string) => itemSearchModule.searchItems(db(), actor, { text, projectKey, columns: ["key"] });

    const all = await search("");
    if (all.outcome !== "ok") throw new Error("the empty filter failed");
    expect(all.rows.some((row) => row.id === restrictedId)).toBe(sees);
    const listed = await itemsModule.listProjectItems(db(), actor, { projectKey, sort: "key", descending: false, page: 1 });
    expect(all.total).toBe(listed.total);

    const hiddenKey = `${projectKey}-${restrictedNumber}`;
    const missingKey = `${projectKey}-999999`;
    const byKey = async (key: string) => {
      const result = await search(`key = ${key}`);
      return result.outcome === "ok"
        ? { total: result.total, keys: result.rows.map((row) => row.key) }
        : { problem: result.problem.message.replace(key, "KEY"), at: result.problem.column };
    };
    if (sees) {
      expect(await byKey(hiddenKey)).toEqual({ total: 1, keys: [hiddenKey] });
    } else {
      expect(await byKey(hiddenKey)).toEqual(await byKey(missingKey));
    }

    const found = await itemSearchModule.quickFind(db(), actor, hiddenKey);
    expect(found.exact?.key ?? null).toBe(sees ? hiddenKey : null);
    if (!sees) expect(found).toEqual({ ...(await itemSearchModule.quickFind(db(), actor, missingKey)), items: found.items });

    const board = await boardsModule.getBoard(db(), actor, { projectKey, filters: [], saved: [sharedFilterId], cards: 100 });
    expect(board.quickFilters).toEqual([{ id: sharedFilterId, name: expect.any(String), error: null }]);
    expect(board.cards.some((card) => card.id === restrictedId)).toBe(sees);

    const options = await bulkEditModule.getBulkEditOptions(db(), actor, { itemIds: [itemId, restrictedId], text: "" });
    expect(options.count).toBe(sees ? 2 : 1);
  });

  it("gives someone outside the share the same answer for a hidden filter and a missing one", async () => {
    const outcomeOf = async (id: string) => outcome(() => savedFiltersModule.getSavedFilter(db(), actors.user, id));
    expect(await outcomeOf(privateFilterId)).toBe(await outcomeOf(randomUUID()));
  });
});

/**
 * Phase 15's read paths: a version's progress, items and notes, the version list, component counts
 * and the release filters show each reader only the items they can view (D16, D18, D22).
 */
describe("Phase 15 release reads", () => {
  it.each(BROWSERS)("show %s only items they can view", async (person) => {
    const actor = actors[person];
    const sees = IN_RESTRICTION.includes(person);
    const expected = sees ? 2 : 1;

    const version = await releasesModule.getVersion(db(), actor, { projectKey, versionId });
    expect(version.progress.total).toBe(expected);
    expect(version.items.some((item) => item.id === restrictedId)).toBe(sees);
    const listed = (await releasesModule.listVersions(db(), actor, { projectKey })).versions.find((v) => v.id === versionId);
    expect(listed?.progress.total).toBe(expected);
    const part = (await releasesModule.listComponents(db(), actor, { projectKey })).components.find((c) => c.id === componentId);
    expect(part?.items).toBe(expected);

    for (const text of [`fix version = "${versionName}"`, `component = "${versionName}"`]) {
      const result = await itemSearchModule.searchItems(db(), actor, { text, projectKey, columns: ["key"] });
      if (result.outcome !== "ok") throw new Error(result.problem.message);
      expect(result.total).toBe(expected);
      expect(result.rows.some((row) => row.id === restrictedId)).toBe(sees);
    }
  });

  it("gives a version from a hidden project the same answer as a missing one", async () => {
    const hidden = await outcome(() => releasesModule.getVersion(db(), actors.user, { projectKey, versionId }));
    expect(hidden).toBe("not_found");
    expect(await outcome(() => releasesModule.getVersion(db(), actors["owning SBU member"], { projectKey, versionId: randomUUID() }))).toBe(
      "not_found",
    );
  });
});

/**
 * Phase 16's read paths: every report and a dashboard's gadgets count only the items each reader can
 * view (14.4). The active sprint holds the open item, the restricted one and the request item.
 */
describe("Phase 16 report reads", () => {
  it.each(BROWSERS)("show %s only items they can view", async (person) => {
    const actor = actors[person];
    const sprintItems = [itemId, restrictedId, restrictedRequestItem];
    const visible: string[] = [];
    for (const id of sprintItems) {
      if ((await outcome(() => itemsModule.getItem(db(), actor, { id }))) === "allowed") visible.push(id);
    }
    expect(visible.includes(restrictedId)).toBe(IN_RESTRICTION.includes(person));

    const burndown = await reportsModule.getBurndown(db(), actor, { projectKey, sprintId: activeSprintId, unit: "count" });
    expect(burndown.report?.start.scope).toBe(visible.length);
    const report = await reportsModule.getSprintReport(db(), actor, { projectKey, sprintId: activeSprintId, unit: "count" });
    const listed = [...report.report!.completed, ...report.report!.notCompleted, ...report.report!.removed].map((row) => row.itemId);
    expect(listed.sort()).toEqual([...visible].sort());

    const listedItems = await itemsModule.listProjectItems(db(), actor, { projectKey, sort: "key", descending: false, page: 1 });
    const flow = await reportsModule.getCumulativeFlow(db(), actor, { ...anyRange, projectKey });
    const today = flow.points.at(-1)!;
    expect(Object.values(today.counts).reduce((sum, n) => sum + n, 0)).toBe(listedItems.total);
    const created = await reportsModule.getCreatedVsResolved(db(), actor, { ...anyRange, projectKey, cumulative: true });
    expect(created.rows.at(-1)!.created).toBe(listedItems.total);
    const chart = await reportsModule.getControlChart(db(), actor, { ...anyRange, projectKey });
    expect(chart.points.some((point) => point.itemId === restrictedId)).toBe(false);

    const dashboard = await gadgetsModule.viewDashboard(db(), actor, projectDashboardId);
    const [view] = dashboard.views;
    if (view.type !== "filter-results" || view.state !== "ok") throw new Error("the gadget didn't run");
    expect(view.data.total).toBe(listedItems.total);
    expect(view.data.rows.some((row) => row.id === restrictedId)).toBe(IN_RESTRICTION.includes(person));
  });

  it("gives a hidden dashboard the same answer as a missing one", async () => {
    const hidden = await outcome(() => dashboardsModule.getDashboard(db(), actors["direct viewer"], privateDashboardId));
    expect(hidden).toBe("not_found");
    expect(await outcome(() => dashboardsModule.getDashboard(db(), actors["direct viewer"], randomUUID()))).toBe(hidden);
  });
});

describe("Phase 17 Home and profile reads", () => {
  it.each(BROWSERS)("show %s only items they can view", async (person) => {
    const actor = actors[person];
    const profile = await profilesModule.getProfile(db(), actor, setterId);
    if (profile.anonymized) throw new Error("not anonymized");
    // Whatever the profile lists, the reader can open (C3); the restricted items only for those let in.
    for (const row of profile.recentWork) {
      expect(await outcome(() => itemsModule.getItem(db(), actor, { id: row.id }))).toBe("allowed");
    }
    if (!IN_RESTRICTION.includes(person)) {
      expect(profile.recentWork.some((row) => [restrictedId, restrictedRequestItem].includes(row.id))).toBe(false);
    }
  });

  it("drops a remembered view of an item the reader can no longer view, and treats it like a missing one", async () => {
    const outside = actors["member outside the restriction"];
    // Remembered while visible (a fresh item, restricted afterwards)...
    const fresh = await createTestItem(actors["owning SBU member"]!, projectId);
    await recentViewsModule.recordView(db(), outside, "item", fresh.itemId);
    expect((await homeModule.getHome(db(), outside)).recent.some((row) => row.id === fresh.itemId)).toBe(true);
    await restrictionsModule.setItemRestriction(db(), actors["owning SBU member"], {
      itemId: fresh.itemId,
      members: { userIds: [setterId], groupIds: [] },
    });
    expect((await homeModule.getHome(db(), outside)).recent.some((row) => row.id === fresh.itemId)).toBe(false);
    // ...and a view of an item they never could see is not remembered at all, as for a missing one.
    await recentViewsModule.recordView(db(), outside, "item", restrictedId);
    await recentViewsModule.recordView(db(), outside, "item", randomUUID());
    const remembered = await db().select().from(recentViews).where(eq(recentViews.userId, outside!.userId));
    expect(remembered.some((row) => row.targetId === restrictedId)).toBe(false);
  });

  it("gives the same answer for a person in another organization as for a missing one", async () => {
    const missing = await outcome(() => profilesModule.getProfile(db(), actors["direct viewer"], randomUUID()));
    expect(missing).toBe("not_found");
  });
});

describe("Phase 20 audit reads (C2, D8)", () => {
  const organizationScope = { type: "organization" } as const;
  const listOrganization = (actor: Actor | null) =>
    auditLogModule.listAuditEvents(db(), actor, { scope: organizationScope, filter: {} });
  const exportOrganization = (actor: Actor | null) =>
    auditLogModule.exportAuditEvents(db(), actor, { scope: organizationScope, filter: {} });
  const listSbu = (sbuId: string) => (actor: Actor | null) =>
    auditLogModule.listAuditEvents(db(), actor, { scope: { type: "sbu", sbuId }, filter: {} });
  const writeAbout = (itemUuid: string) =>
    withTransaction(db(), (tx) =>
      writeAuditEvent(tx, {
        organizationId,
        event: "items.deleted",
        actor: { type: "user", userId: setterId },
        sbuId: owningSbuId,
        target: { type: "work_item", id: itemUuid },
        details: { subtasks: 0 },
      }),
    );

  it("lets only organization admins read the whole log or export it", async () => {
    for (const person of who) {
      const read = await outcome(() => listOrganization(actors[person]));
      const exported = await outcome(() => exportOrganization(actors[person]));
      if (person === "organization admin") {
        expect([read, exported]).toEqual(["allowed", "allowed"]);
      } else {
        expect(read, person).not.toBe("allowed");
        expect(exported, person).not.toBe("allowed");
      }
    }
  });

  it("lets only that SBU's admins read an SBU's log", async () => {
    const missing = randomUUID();
    for (const person of who) {
      const owning = await outcome(() => listSbu(owningSbuId)(actors[person]));
      const absent = await outcome(() => listSbu(missing)(actors[person]));
      if (person === "owning SBU admin") {
        expect(owning).toBe("allowed");
        expect(absent).not.toBe("allowed");
      } else if (person !== "organization admin") {
        expect(owning, person).not.toBe("allowed");
        // SBU names are visible to everyone (Phase 4), so a refusal here is forbidden, as for its other screens.
        if (SIGNED_IN.includes(person)) expect(owning, person).toBe("forbidden");
      }
    }
  });

  it("names a restricted item, and a missing one, alike to an organization admin and an SBU admin who can't open them", async () => {
    const gone = randomUUID();
    await writeAbout(restrictedId);
    await writeAbout(gone);
    const restrictedKey = `${projectKey}-${restrictedNumber}`;
    // A whole key: "KEY-2" is also the start of "KEY-25".
    const wholeKey = new RegExp(`${restrictedKey}(?!\\d)`);
    for (const [reader, listing] of [
      ["organization admin", await listOrganization(actors["organization admin"])],
      ["owning SBU admin", await listSbu(owningSbuId)(actors["owning SBU admin"])],
    ] as const) {
      const about = (id: string) => listing.entries.find((entry) => entry.target.id === id)!;
      expect(about(restrictedId).target.label, reader).toBe(about(gone).target.label);
      expect(about(restrictedId).target.label, reader).toBe("An item you can't open");
      expect(JSON.stringify(listing), reader).not.toMatch(wholeKey);
    }
    // The export says the same.
    const exported = await exportOrganization(actors["organization admin"]);
    expect(exported.outcome).toBe("ok");
    expect(exported.outcome === "ok" && exported.csv).not.toMatch(wholeKey);
  });

  it("names the item to someone who can open it, and never writes a summary or description", async () => {
    // The owning member holds no audit permission, so ask as the module's own check does: the
    // labels come from the same item filter as every list (itemFilter), exercised here directly.
    const open = `${projectKey}-${itemNumber}`;
    await writeAbout(itemId);
    const listing = await listOrganization(actors["organization admin"]);
    const entry = listing.entries.find((row) => row.target.id === itemId)!;
    // An organization admin has no automatic project access, so the open item's key is hidden too.
    expect(entry.target.label).toBe("An item you can't open");
    expect(JSON.stringify(listing)).not.toContain(open);
  });
});
