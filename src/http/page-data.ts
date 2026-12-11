import { notFound } from "next/navigation";
import { z } from "zod";

import { getImport, listImports } from "@/workflows/import-csv";
import { gitHubWebUrl } from "@/config/runtime";
import { getDatabase } from "@/db";
import { getGitHubSetup, listProjectRepositories } from "@/modules/code-hosts/connections";
import { getItemDevelopment } from "@/modules/code-hosts/development";
import { AppError } from "@/infrastructure/errors/app-error";
import { getGroup, listOrganizationGroups, listSbuGroups } from "@/modules/groups/groups";
import { searchPeople } from "@/modules/organization/people";
import { listFields } from "@/modules/fields/fields";
import { getBoardCardFields, getProjectFieldSetup } from "@/modules/fields/project-fields";
import { getSettings } from "@/modules/organization/settings";
import { getUser, listUsers } from "@/modules/organization/users";
import type { Actor } from "@/modules/permissions/authorize";
import {
  getProject,
  getProjectAccess,
  listLeadCandidates,
  listProjects,
  projectHasBacklog,
  projectHasTimeline,
} from "@/modules/projects/projects";
import { listComments } from "@/modules/comments/comments";
import type { CommentOrder } from "@/modules/comments/comment-rules";
import { listWorkLogs } from "@/modules/time-tracking/work-logs";
import { listItemLinks } from "@/modules/work-items/links";
import { getTimeline } from "@/modules/work-items/timeline";
import type { TimelineView } from "@/modules/work-items/timeline-rules";
import { getSbu, listSbuMembers, listSbus, reviewSbuAccess } from "@/modules/sbus/sbus";
import { listProjectAccessRequests } from "@/modules/work-items/access-requests";
import { LIST_SORTS, parseItemKey, type ListSort } from "@/modules/work-items/item-rules";
import { getProjectItemTypes, listItemTypes } from "@/modules/work-items/item-types";
import { parseBoardView } from "@/modules/boards/board-rules";
import { getBoard, getBoardSettings } from "@/modules/boards/boards";
import { getWorkflow } from "@/modules/workflows/workflows";
import type { BacklogView } from "@/modules/sprints/sprint-rules";
import { getBacklog } from "@/modules/sprints/sprints";
import { getItemRestriction, listRestrictedItems } from "@/modules/work-items/restrictions";
import {
  getCreateItemOptions,
  getItem,
  listItemHistory,
  listProjectItems,
} from "@/modules/work-items/work-items";

import { countUnread, listNotifications } from "@/modules/notifications/notifications";
import { getMyPreferences } from "@/modules/notifications/preferences";
import { getItemWatch } from "@/modules/notifications/watching";
import {
  getQuickFilterSettings,
  getSavedFilter,
  listSavedFilters,
  shareTargets,
} from "@/modules/filters/saved-filters";
import { filterOptions, searchItems, type SearchInput } from "@/modules/search/item-search";
import { getBulkEdit, getBulkEditOptions } from "@/workflows/bulk-edit";
import { currentKeyForOldKey } from "@/modules/projects/project-lifecycle";
import { listArchivedProjects } from "@/workflows/delete-project";
import { listMoveTargets, previewMove } from "@/workflows/move-item";
import { listTrash } from "@/modules/work-items/trash";
import { getVersion, listComponents, listVersions } from "@/modules/releases/releases";
import type { ReportUnit } from "@/modules/reports/report-rules";
import {
  getBurndown,
  getControlChart,
  getCreatedVsResolved,
  getCumulativeFlow,
  getSprintReport,
  getVelocity,
  listReports,
  type ReportKind,
} from "@/modules/reports/reports";
import { getHome } from "@/modules/home/home";
import { recordView } from "@/modules/home/recent-views";
import { getProfile } from "@/modules/organization/profiles";
import { listDashboards } from "@/modules/dashboards/dashboards";
import { getGadgetOptions, viewDashboard } from "@/modules/dashboards/gadgets";

import {
  listLinkTypesForAdmin,
  listPriorities,
  listResolutionsForAdmin,
} from "@/modules/work-items/global-lists";

import { listAuditEvents, type AuditScope } from "@/modules/auditing/audit-log";
import { decodeCursor, parseAuditFilter } from "@/modules/auditing/audit-rules";

import { loadForPage } from "./current-actor";

export const loadUsersPage = (actor: Actor) => loadForPage(() => listUsers(getDatabase(), actor));

export const loadUserPage = (actor: Actor, userId: string) =>
  loadForPage(() => getUser(getDatabase(), actor, userId));

export const loadSettingsPage = (actor: Actor) =>
  loadForPage(() => getSettings(getDatabase(), actor));

export const loadSbusPage = (actor: Actor) => loadForPage(() => listSbus(getDatabase(), actor));

export const loadSbuPage = (actor: Actor, sbuId: string) =>
  loadForPage(async () => {
    const sbu = await getSbu(getDatabase(), actor, sbuId);
    const may = new Set(sbu.permissions);
    return {
      sbu,
      members: may.has("sbu.view-members")
        ? await listSbuMembers(getDatabase(), actor, sbuId)
        : undefined,
      groups: may.has("sbu.manage-groups")
        ? await listSbuGroups(getDatabase(), actor, sbuId)
        : undefined,
      projects: await listProjects(getDatabase(), actor, { sbuId }),
    };
  });

export const loadSbuPersonPage = (actor: Actor, sbuId: string, userId: string) =>
  loadForPage(async () => ({
    sbu: await getSbu(getDatabase(), actor, sbuId),
    review: await reviewSbuAccess(getDatabase(), actor, { sbuId, userId }),
  }));

export const loadOrganizationGroupsPage = (actor: Actor) =>
  loadForPage(() => listOrganizationGroups(getDatabase(), actor));

export const loadGroupPage = (actor: Actor, groupId: string, find: string) =>
  loadForPage(async () => {
    const group = await getGroup(getDatabase(), actor, groupId);
    const inGroup = new Set(group.members.map((member) => member.userId));
    // An SBU group's members come from the SBU (D3); an organization group's from a search (C5).
    const candidates = group.sbuId
      ? (await listSbuMembers(getDatabase(), actor, group.sbuId))
          .filter((member) => member.status === "active")
          .map((member) => ({ id: member.userId, name: member.name, email: member.email }))
      : find
        ? await searchPeople(getDatabase(), actor, find)
        : [];
    return { group, candidates: candidates.filter((person) => !inGroup.has(person.id)) };
  });

export const loadProjectsPage = (actor: Actor) =>
  loadForPage(async () => ({
    projects: await listProjects(getDatabase(), actor),
    sbus: await listSbus(getDatabase(), actor),
  }));

/** A project by key. A malformed key looks the same as a missing project. */
export function pageKey(value: string): string {
  const key = decodeURIComponent(value);
  if (!/^[A-Z]{2,10}$/.test(key)) notFound();
  return key;
}

export const loadProjectPage = (actor: Actor, key: string) =>
  loadForPage(async () => ({
    project: await getProject(getDatabase(), actor, key),
    recent: await listProjectItems(getDatabase(), actor, {
      projectKey: key,
      sort: "updated",
      descending: true,
      page: 1,
    }),
  }));

/** The current key of a project, when the address holds an old one the reader may follow (1.7, C1). */
export async function currentProjectKey(actor: Actor, oldKey: string): Promise<string | null> {
  try {
    return await currentKeyForOldKey(getDatabase(), actor, oldKey);
  } catch (error) {
    // The page itself sends someone without a live session to sign in.
    if (error instanceof AppError) return null;
    throw error;
  }
}

/** The copy form: the item and the projects a copy may go to (2.7, Phase 18 D11). */
export const loadItemClonePage = (actor: Actor, key: { projectKey: string; number: number }) =>
  loadForPage(async () => {
    const item = await getItem(getDatabase(), actor, key);
    return { item, targets: await listMoveTargets(getDatabase(), actor, { itemId: item.id, forCopy: true }) };
  });

/** The move form: the item, where it can go, and what moving it to the chosen project changes (2.8, D13). */
export const loadItemMovePage = (actor: Actor, key: { projectKey: string; number: number }, to: string) =>
  loadForPage(async () => {
    const item = await getItem(getDatabase(), actor, key);
    if (!item.permissions.includes("items.edit")) throw new AppError("not_found");
    const targets = await listMoveTargets(getDatabase(), actor, { itemId: item.id });
    const chosen = targets.find((target) => target.key === to);
    return {
      item,
      targets,
      chosen,
      preview: chosen ? await previewMove(getDatabase(), actor, { itemId: item.id, targetProjectId: chosen.id }) : undefined,
    };
  });

/** A project's trash (2.10, D19). */
/** A project's imports and its upload form (17.2, Phase 19 D8). Needs "create items" there. */
export const loadImportsPage = (actor: Actor, key: string) =>
  loadForPage(async () => ({
    project: await getProject(getDatabase(), actor, key),
    imports: await listImports(getDatabase(), actor, key),
  }));

/** One import: its mapping, check, progress and result. */
export const loadImportPage = (actor: Actor, runId: string) =>
  loadForPage(async () => {
    const run = await getImport(getDatabase(), actor, runId);
    return { run, project: await getProject(getDatabase(), actor, run.projectKey) };
  });

export const loadTrashPage = (actor: Actor, key: string) =>
  loadForPage(async () => listTrash(getDatabase(), actor, { projectKey: key }));

/** Archiving, key change and trash, for people who administer the project (1.6, 1.7). */
export const loadProjectLifecyclePage = (actor: Actor, key: string) =>
  loadForPage(async () => {
    // Not through `administeredProject`: an archived project must still show its way back.
    const project = await getProject(getDatabase(), actor, key);
    if (!project.permissions.includes("project.administer")) throw new AppError("not_found");
    return { project };
  });

/** The GitHub settings screen, for people with `code-hosts.manage` (Phase 23 D25). */
export const loadGitHubPage = (actor: Actor) => loadForPage(() => getGitHubSetup(getDatabase(), actor));

/** A project's connected repositories, read only, for people who administer it (Phase 23 D25). */
export const loadProjectRepositoriesPage = (actor: Actor, key: string) =>
  loadForPage(async () => {
    const project = await administeredProject(actor, key);
    return { project, repositories: await listProjectRepositories(getDatabase(), actor, project.id) };
  });

/** Archived projects, for the organization admin who deletes them (1.6, C3). */
export const loadArchivedProjectsPage = (actor: Actor) =>
  loadForPage(() => listArchivedProjects(getDatabase(), actor));

export const loadProjectSettingsPage = (actor: Actor, key: string, find: string) =>
  loadForPage(async () => {
    const project = await administeredProject(actor, key);
    return {
      project,
      access: await getProjectAccess(getDatabase(), actor, project.id),
      leads: await listLeadCandidates(getDatabase(), actor, project.id),
      people: find ? await searchPeople(getDatabase(), actor, find) : [],
    };
  });

/** An ID from an address. A malformed one looks the same as a missing one. */
export function pageId(value: string): string {
  if (!z.uuid().safeParse(value).success) notFound();
  return value;
}

/** Text from a query string, cut to a length. */
export function pageText(value: string | string[] | undefined, max = 100): string {
  return typeof value === "string" ? value.slice(0, max) : "";
}

/** A project's settings screen: only for people who administer it. */
async function administeredProject(actor: Actor, key: string) {
  const project = await getProject(getDatabase(), actor, key);
  if (!project.permissions.includes("project.administer")) throw new AppError("not_found");
  // The count shown on the Requests tab.
  const openRequests = (await listProjectAccessRequests(getDatabase(), actor, project.id)).length;
  return { ...project, openRequests };
}

/** Sort and page from the address; anything unknown falls back to the defaults. */
export function pageSort(
  sort: string | string[] | undefined,
  order: string | string[] | undefined,
  page: string | string[] | undefined,
): { sort: ListSort; descending: boolean; page: number } {
  const chosen = LIST_SORTS.find((candidate) => candidate === sort);
  return {
    sort: chosen ?? "key",
    descending: chosen ? order === "desc" : true,
    page: typeof page === "string" && /^\d{1,6}$/.test(page) ? Number(page) : 1,
  };
}

export const loadItemsPage = (actor: Actor, key: string, list: ReturnType<typeof pageSort>) =>
  loadForPage(async () => ({
    project: await getProject(getDatabase(), actor, key),
    list: await listProjectItems(getDatabase(), actor, { projectKey: key, ...list }),
  }));

export const loadCreateItemPage = (actor: Actor, key: string, parentKey: string) =>
  loadForPage(async () => {
    const parent = parentKey ? parseItemKey(parentKey) : null;
    if (parentKey && !parent) throw new AppError("not_found");
    return {
      project: await getProject(getDatabase(), actor, key),
      options: await getCreateItemOptions(getDatabase(), actor, {
        projectKey: key,
        parent: parent ?? undefined,
      }),
    };
  });

export const loadItemPage = (
  actor: Actor,
  key: { projectKey: string; number: number },
  options: { children?: number; comments?: number; order?: CommentOrder; commits?: number } = {},
) =>
  loadForPage(async () => {
    const item = await getItem(getDatabase(), actor, key, options);
    // Remembered for Home (Phase 17 D5), after the read and never failing the page.
    await recordView(getDatabase(), actor, "item", item.id);
    return {
      item,
      links: await listItemLinks(getDatabase(), actor, item.id),
      history: await listItemHistory(getDatabase(), actor, item.id),
      // The activity (9.4, Phase 12 D10): comments and work logs beside the history.
      comments: await listComments(getDatabase(), actor, {
        itemId: item.id,
        limit: options.comments,
        order: options.order,
      }),
      workLogs: await listWorkLogs(getDatabase(), actor, item.id),
      // Watching (11.1, Phase 13 D1, D4).
      watch: await getItemWatch(getDatabase(), actor, item.id),
      // GitHub activity (Phase 23 D15).
      development: await getItemDevelopment(getDatabase(), actor, {
        itemId: item.id,
        commits: options.commits,
        webUrl: gitHubWebUrl(),
      }),
      // Not in an archived project, where nothing can be changed (Phase 18 D2).
      restriction: item.permissions.includes("items.edit") && !item.project.archived
        ? await getItemRestriction(getDatabase(), actor, item.id)
        : null,
    };
  });

export const loadProjectItemTypesPage = (actor: Actor, key: string) =>
  loadForPage(async () => {
    const project = await administeredProject(actor, key);
    return { project, types: await getProjectItemTypes(getDatabase(), actor, project.id) };
  });

export const loadRestrictedItemsPage = (actor: Actor, key: string) =>
  loadForPage(async () => {
    const project = await administeredProject(actor, key);
    return { project, items: await listRestrictedItems(getDatabase(), actor, project.id) };
  });

export const loadAccessRequestsPage = (actor: Actor, key: string) =>
  loadForPage(async () => {
    const project = await administeredProject(actor, key);
    return { project, requests: await listProjectAccessRequests(getDatabase(), actor, project.id) };
  });

export const loadItemTypesPage = (actor: Actor) =>
  loadForPage(() => listItemTypes(getDatabase(), actor));

/** The global lists, for people who hold `lists.manage` (Phase 20 D1). */
export const loadPrioritiesPage = (actor: Actor) =>
  loadForPage(() => listPriorities(getDatabase(), actor));
export const loadResolutionsPage = (actor: Actor) =>
  loadForPage(() => listResolutionsForAdmin(getDatabase(), actor));
export const loadLinkTypesPage = (actor: Actor) =>
  loadForPage(() => listLinkTypesForAdmin(getDatabase(), actor));

/** The organization's custom fields, for organization admins (Phase 10 D18). */
export const loadFieldsPage = (actor: Actor) => loadForPage(() => listFields(getDatabase(), actor));

/** A project's custom field setup per item type, for people who administer it (Phase 10 D12). */
export const loadProjectFieldsPage = (actor: Actor, key: string) =>
  loadForPage(async () => {
    const project = await administeredProject(actor, key);
    return { project, setup: await getProjectFieldSetup(getDatabase(), actor, project.id) };
  });

export const loadWorkflowPage = (actor: Actor, key: string) =>
  loadForPage(() => getWorkflow(getDatabase(), actor, { projectKey: key }));

/** A board, with its lanes, quick filters and card count from the address (Phase 7 D17, D18). */
export const loadBoardPage = (actor: Actor, key: string, view: ReturnType<typeof parseBoardView>) =>
  loadForPage(() =>
    getBoard(getDatabase(), actor, { projectKey: key, filters: view.filters, cards: view.cards }),
  );

export const loadBoardSettingsPage = (actor: Actor, key: string) =>
  loadForPage(async () => {
    const project = await administeredProject(actor, key);
    return {
      project,
      settings: await getBoardSettings(getDatabase(), actor, { projectKey: key }),
      cardFields: await getBoardCardFields(getDatabase(), actor, project.id),
      // Saved filters as quick filters on the board and backlog (Phase 14 D22).
      quickFilters: await getQuickFilterSettings(getDatabase(), actor, key),
    };
  });

/** Whether a project's sidebar links to a backlog (Phase 8 D19). False when it can't be browsed. */
export const loadProjectHasBacklog = (actor: Actor, key: string) =>
  projectHasBacklog(getDatabase(), actor, key);

/** Whether a project's sidebar links to a timeline (Phase 9 D13). False when it can't be browsed. */
export const loadProjectHasTimeline = (actor: Actor, key: string) =>
  projectHasTimeline(getDatabase(), actor, key);

/** A timeline, with its zoom, expanded epics and Done epics from the address (Phase 9 D14). */
export const loadTimelinePage = (actor: Actor, key: string, view: TimelineView) =>
  loadForPage(() => getTimeline(getDatabase(), actor, { projectKey: key, view }));

/** A backlog, with its quick filters, text and row count from the address (Phase 8 D12). */
export const loadBacklogPage = (actor: Actor, key: string, view: BacklogView) =>
  loadForPage(() => getBacklog(getDatabase(), actor, { projectKey: key, view }));

/** The unread count on the bell (Phase 13 D16, D17), counted on each screen load. */
export const loadUnreadCount = (actor: Actor) => loadForPage(() => countUnread(getDatabase(), actor));

export const loadNotificationsPage = (actor: Actor, unreadOnly: boolean, before: string | undefined) =>
  loadForPage(() =>
    listNotifications(getDatabase(), actor, {
      unreadOnly,
      before: before && z.uuid().safeParse(before).success ? before : undefined,
    }),
  );

export const loadNotificationChoicesPage = (actor: Actor) =>
  loadForPage(() => getMyPreferences(getDatabase(), actor));

export const loadItemWatch = (actor: Actor, itemId: string) =>
  loadForPage(() => getItemWatch(getDatabase(), actor, itemId));

/**
 * The search list (8.1 to 8.5, Phase 14 D14 to D19), with what the builder offers, the saved
 * filter it came from, and the side panel's item. A panel item the reader can't view, or a missing
 * one, shows as "not found or no access" without failing the list (C3).
 */
export const loadSearchPage = (actor: Actor, input: SearchInput, open: string) =>
  loadForPage(async () => {
    const filter = input.filterId ? await getSavedFilter(getDatabase(), actor, input.filterId) : null;
    const result = await searchItems(getDatabase(), actor, input);
    const key = open ? parseItemKey(open) : null;
    let panel: Awaited<ReturnType<typeof getItem>> | "hidden" | null = null;
    if (open) {
      try {
        if (!key) throw new AppError("not_found");
        panel = await getItem(getDatabase(), actor, key);
      } catch (error) {
        if (!(error instanceof AppError) || error.code !== "not_found") throw error;
        panel = "hidden";
      }
    }
    return { result, filter, panel, options: await filterOptions(getDatabase(), actor) };
  });

export const loadFiltersPage = (actor: Actor) => loadForPage(() => listSavedFilters(getDatabase(), actor));

export const loadFilterPage = (actor: Actor, filterId: string) =>
  loadForPage(async () => {
    const filter = await getSavedFilter(getDatabase(), actor, filterId);
    return { filter, targets: filter.mine ? await shareTargets(getDatabase(), actor) : null };
  });

export const loadBulkNewPage = (actor: Actor, input: { itemIds: string[] | null; text: string; filterId: string | null }) =>
  loadForPage(() => getBulkEditOptions(getDatabase(), actor, input));

export const loadBulkPage = (actor: Actor, jobId: string) =>
  loadForPage(() => getBulkEdit(getDatabase(), actor, jobId));

/** A project's versions (Phase 15 D18). */
export const loadReleasesPage = (actor: Actor, key: string) =>
  loadForPage(() => listVersions(getDatabase(), actor, { projectKey: key }));

/** One version with a page of its items (D14 to D18). */
export const loadVersionPage = (actor: Actor, key: string, versionId: string, page: number) =>
  loadForPage(() => getVersion(getDatabase(), actor, { projectKey: key, versionId, page }));

/** A project's components (D18). */
export const loadComponentsPage = (actor: Actor, key: string) =>
  loadForPage(() => listComponents(getDatabase(), actor, { projectKey: key }));

/** A project's reports (Phase 16 D5). */
export const loadReportsPage = (actor: Actor, key: string) =>
  loadForPage(() => listReports(getDatabase(), actor, { projectKey: key }));

export type ReportChoices = {
  sprintId?: string;
  unit: ReportUnit;
  from: string;
  to: string;
  typeIds: string[];
  cumulative: boolean;
};

/** One report with the choices from its address (D7 to D12). An unknown report is not found. */
export const loadReportPage = (actor: Actor, key: string, kind: string, choices: ReportChoices) =>
  loadForPage(async () => {
    const database = getDatabase();
    const input = { projectKey: key, ...choices };
    switch (kind as ReportKind) {
      case "burndown":
        return { kind: "burndown" as const, data: await getBurndown(database, actor, input) };
      case "velocity":
        return { kind: "velocity" as const, data: await getVelocity(database, actor, input) };
      case "sprint":
        return { kind: "sprint" as const, data: await getSprintReport(database, actor, input) };
      case "cumulative-flow":
        return { kind: "cumulative-flow" as const, data: await getCumulativeFlow(database, actor, input) };
      case "created-resolved":
        return { kind: "created-resolved" as const, data: await getCreatedVsResolved(database, actor, input) };
      case "control-chart":
        return { kind: "control-chart" as const, data: await getControlChart(database, actor, input) };
      default:
        throw new AppError("not_found");
    }
  });

/** Dashboards: mine and shared with me (Phase 16 D16). */
export const loadDashboardsPage = (actor: Actor) => loadForPage(() => listDashboards(getDatabase(), actor));

/** A dashboard with what each gadget shows the reader, and the owner's editing choices (D16, D17). */
export const loadDashboardPage = (actor: Actor, dashboardId: string, activity?: { gadgetId: string; limit: number }) =>
  loadForPage(async () => {
    const dashboard = await viewDashboard(getDatabase(), actor, dashboardId, { activity });
    return {
      dashboard,
      options: dashboard.mine ? await getGadgetOptions(getDatabase(), actor) : null,
      targets: dashboard.mine ? await shareTargets(getDatabase(), actor) : null,
    };
  });

export const loadHomePage = (actor: Actor) => loadForPage(() => getHome(getDatabase(), actor));

export const loadProfilePage = (actor: Actor, userId: string) => {
  // A malformed address looks the same as a missing person.
  const parsed = z.uuid().safeParse(userId);
  return loadForPage(() => getProfile(getDatabase(), actor, parsed.success ? parsed.data : crypto.randomUUID()));
};

type AuditParams = Record<string, string | string[] | undefined>;

/** One screen of the audit log with its filter and the names the filter bar shows (Phase 20 D9). */
export const loadAuditPage = (actor: Actor, scope: AuditScope, params: AuditParams) =>
  loadForPage(async () => {
    const parsed = parseAuditFilter((name) => pageText(params[name]) || undefined);
    // An SBU's own log is already that SBU's.
    const filter = scope.type === "sbu" ? { ...parsed, sbuId: undefined } : parsed;
    const cursor =
      decodeCursor(pageText(params.older), "older") ?? decodeCursor(pageText(params.newer), "newer");
    const listing = await listAuditEvents(getDatabase(), actor, { scope, filter, cursor });
    const sbus = scope.type === "organization" ? await listSbus(getDatabase(), actor) : undefined;
    const names = {
      actor: listing.entries.find((entry) => entry.actor.id === filter.actorUserId)?.actor.label,
      target: listing.entries.find((entry) => entry.target.id === filter.targetId)?.target.label,
    };
    return { listing, filter, sbus, names };
  });
