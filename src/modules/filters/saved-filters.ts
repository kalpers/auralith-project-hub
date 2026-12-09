import { and, asc, count, eq, inArray, isNull, notInArray, sql, type SQL } from "drizzle-orm";

import type { Database } from "@/db";
import { groups, projectQuickFilters, projects, savedFilters, savedFilterShares, sbus, users } from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import { withTransaction, type Transaction } from "@/infrastructure/transactions/with-transaction";
import { requireUser, type Actor, type AuthorizedUser } from "@/modules/permissions/authorize";
import { readableFilter } from "@/modules/permissions/filter-access";
import { holdsOnProject, inGroup, projectFilter, requireProjectPermission } from "@/modules/permissions/project-access";

import { compileFilter, type CompiledFilter } from "./compile";
import { filterContext } from "./filter-context";
import { parseColumns, type ColumnId } from "./filter-fields";
import { FilterError, MAX_FILTER_TEXT } from "./filter-language";
import { MAX_QUICK_FILTERS, MAX_SAVED_FILTERS, MAX_SHARES, normalizeFilterName } from "./saved-filter-rules";

/**
 * Saved filters (8.4, Phase 14 D20 to D23): a person's named filter text and columns, private
 * unless they share it with groups or SBUs they belong to or projects they can browse. Every reader
 * runs it under their own access; someone else's shows its text only when it names nothing hidden
 * from them (C4). Only the owner changes it. Nothing here is audited (D23), and the text is never
 * logged (D33).
 */

type FilterRow = typeof savedFilters.$inferSelect;

const user = (id: string) => sql`${id}::uuid`;

/** A filter the reader may open, locked for a change when asked. Hidden and missing alike. */
async function readable(tx: Transaction, reader: AuthorizedUser, filterId: string, lock = false): Promise<FilterRow> {
  const query = tx
    .select()
    .from(savedFilters)
    .where(
      and(eq(savedFilters.id, filterId), eq(savedFilters.organizationId, reader.organizationId), readableFilter(reader.id)),
    )
    .$dynamic();
  const [row] = lock ? await query.for("update") : await query;
  if (!row) throw new AppError("not_found");
  return row;
}

/** The reader's own filter. Someone else's, shared or not, is not found to them for changes. */
async function owned(tx: Transaction, owner: AuthorizedUser, filterId: string): Promise<FilterRow> {
  const row = await readable(tx, owner, filterId, true);
  if (row.ownerUserId !== owner.id) throw new AppError("not_found");
  return row;
}

/**
 * Whether the filter text compiles for its owner now. A mistake, or a project or item they can no
 * longer view, refuses the save with where it is.
 */
async function checkOwnText(tx: Transaction, owner: AuthorizedUser, text: string): Promise<void> {
  if (text.length > MAX_FILTER_TEXT) throw new FilterError("The filter is too long", MAX_FILTER_TEXT, text.length);
  await compileFilter(await filterContext(tx, owner, false), text);
}

/** Whether a reader would see a hidden reference in someone else's text (C4). */
async function hidesReferences(tx: Transaction, reader: AuthorizedUser, text: string): Promise<boolean> {
  try {
    return (await compileFilter(await filterContext(tx, reader, true), text)).hiddenReferences;
  } catch (error) {
    if (error instanceof FilterError) return false;
    throw error;
  }
}

/** One person's filters are counted under a lock on them, so two saves can't pass the limit (D20). */
async function lockOwner(tx: Transaction, owner: AuthorizedUser): Promise<void> {
  await tx.select({ id: users.id }).from(users).where(eq(users.id, owner.id)).for("update");
}

function cleanName(input: string): string {
  const name = normalizeFilterName(input);
  if (name === null) throw new AppError("validation_failed");
  return name;
}

/** A name another of the owner's filters has, in any case. */
async function nameTaken(tx: Transaction, ownerId: string, name: string, except?: string): Promise<boolean> {
  const [row] = await tx
    .select({ total: count() })
    .from(savedFilters)
    .where(
      and(
        eq(savedFilters.ownerUserId, ownerId),
        sql`lower(${savedFilters.name}) = lower(${name})`,
        except ? sql`${savedFilters.id} <> ${except}` : undefined,
      ),
    );
  return row.total > 0;
}

/** My filters and Shared with me (D20), by name. */
export async function listSavedFilters(database: Database, actor: Actor | null) {
  return withTransaction(database, async (tx) => {
    const reader = await requireUser(tx, actor);
    const rows = await tx
      .select({
        id: savedFilters.id,
        name: savedFilters.name,
        ownerUserId: savedFilters.ownerUserId,
        ownerName: users.name,
        updatedAt: savedFilters.updatedAt,
        shares: sql<number>`(select count(*)::int from saved_filter_shares s where s.filter_id = ${savedFilters.id})`,
      })
      .from(savedFilters)
      .innerJoin(users, eq(users.id, savedFilters.ownerUserId))
      .where(and(eq(savedFilters.organizationId, reader.organizationId), readableFilter(reader.id)))
      .orderBy(asc(sql`lower(${savedFilters.name})`), asc(savedFilters.id));
    return {
      mine: rows
        .filter((row) => row.ownerUserId === reader.id)
        .map(({ id, name, updatedAt, shares }) => ({ id, name, updatedAt, shared: shares > 0 })),
      shared: rows
        .filter((row) => row.ownerUserId !== reader.id)
        .map(({ id, name, ownerName, updatedAt }) => ({ id, name, ownerName, updatedAt })),
    };
  });
}

/** Who a filter is shared with, by name, for its owner. */
async function sharesOf(tx: Transaction, filterId: string) {
  const rows = await tx
    .select({
      groupId: savedFilterShares.groupId,
      sbuId: savedFilterShares.sbuId,
      projectId: savedFilterShares.projectId,
      groupName: groups.name,
      sbuName: sbus.name,
      projectName: projects.name,
      projectKey: projects.key,
    })
    .from(savedFilterShares)
    .leftJoin(groups, eq(groups.id, savedFilterShares.groupId))
    .leftJoin(sbus, eq(sbus.id, savedFilterShares.sbuId))
    .leftJoin(projects, eq(projects.id, savedFilterShares.projectId))
    .where(eq(savedFilterShares.filterId, filterId));
  return {
    groups: rows.flatMap((row) => (row.groupId ? [{ id: row.groupId, name: row.groupName ?? "" }] : [])),
    sbus: rows.flatMap((row) => (row.sbuId ? [{ id: row.sbuId, name: row.sbuName ?? "" }] : [])),
    projects: rows.flatMap((row) =>
      row.projectId ? [{ id: row.projectId, name: row.projectName ?? "", key: row.projectKey ?? "" }] : [],
    ),
  };
}

export type SavedFilterView = {
  id: string;
  name: string;
  mine: boolean;
  ownerName: string;
  /** Null when it names a project or item the reader can't view (C4). */
  query: string | null;
  columns: ColumnId[];
  version: number;
  shares: Awaited<ReturnType<typeof sharesOf>> | null;
};

async function viewOf(tx: Transaction, reader: AuthorizedUser, row: FilterRow): Promise<SavedFilterView> {
  const mine = row.ownerUserId === reader.id;
  const [owner] = await tx.select({ name: users.name }).from(users).where(eq(users.id, row.ownerUserId));
  const hidden = !mine && (await hidesReferences(tx, reader, row.query));
  return {
    id: row.id,
    name: row.name,
    mine,
    ownerName: owner?.name ?? "",
    query: hidden ? null : row.query,
    columns: parseColumns(row.columns),
    version: row.version,
    shares: mine ? await sharesOf(tx, row.id) : null,
  };
}

export async function getSavedFilter(database: Database, actor: Actor | null, filterId: string): Promise<SavedFilterView> {
  return withTransaction(database, async (tx) => {
    const reader = await requireUser(tx, actor);
    return viewOf(tx, reader, await readable(tx, reader, filterId));
  });
}

/**
 * A filter's text for running it (D21): the reader's own as written, someone else's leniently, so
 * names hidden from the reader match nothing (C4). Used by the list and quick filters.
 */
export async function savedFilterToRun(tx: Transaction, reader: AuthorizedUser, filterId: string) {
  const row = await readable(tx, reader, filterId);
  return { query: row.query, columns: parseColumns(row.columns), lenient: row.ownerUserId !== reader.id, name: row.name };
}

/** Saves a new private filter (D20). Throws `FilterError` for a mistake in its text. */
export async function saveFilter(
  database: Database,
  actor: Actor | null,
  input: { name: string; query: string; columns: readonly string[] },
): Promise<string> {
  return withTransaction(database, async (tx) => {
    const owner = await requireUser(tx, actor);
    const name = cleanName(input.name);
    await checkOwnText(tx, owner, input.query);
    await lockOwner(tx, owner);
    const [{ total }] = await tx.select({ total: count() }).from(savedFilters).where(eq(savedFilters.ownerUserId, owner.id));
    if (total >= MAX_SAVED_FILTERS) throw new AppError("conflict");
    if (await nameTaken(tx, owner.id, name)) throw new AppError("conflict");
    const [created] = await tx
      .insert(savedFilters)
      .values({
        organizationId: owner.organizationId,
        ownerUserId: owner.id,
        name,
        query: input.query,
        columns: parseColumns(input.columns),
      })
      .returning({ id: savedFilters.id });
    return created.id;
  });
}

/** The owner overwrites its name, text and columns (D23). */
export async function updateFilter(
  database: Database,
  actor: Actor | null,
  input: { filterId: string; name: string; query: string; columns: readonly string[]; expectedVersion: number },
): Promise<void> {
  await withTransaction(database, async (tx) => {
    const owner = await requireUser(tx, actor);
    const row = await owned(tx, owner, input.filterId);
    const name = cleanName(input.name);
    if (row.version !== input.expectedVersion) throw new AppError("conflict");
    await checkOwnText(tx, owner, input.query);
    if (await nameTaken(tx, owner.id, name, row.id)) throw new AppError("conflict");
    await tx
      .update(savedFilters)
      .set({
        name,
        query: input.query,
        columns: parseColumns(input.columns),
        version: sql`${savedFilters.version} + 1`,
        updatedAt: sql`now()`,
      })
      .where(eq(savedFilters.id, row.id));
  });
}

export async function renameFilter(
  database: Database,
  actor: Actor | null,
  input: { filterId: string; name: string; expectedVersion: number },
): Promise<void> {
  await withTransaction(database, async (tx) => {
    const owner = await requireUser(tx, actor);
    const row = await owned(tx, owner, input.filterId);
    const name = cleanName(input.name);
    if (row.version !== input.expectedVersion) throw new AppError("conflict");
    if (await nameTaken(tx, owner.id, name, row.id)) throw new AppError("conflict");
    await tx
      .update(savedFilters)
      .set({ name, version: sql`${savedFilters.version} + 1`, updatedAt: sql`now()` })
      .where(eq(savedFilters.id, row.id));
  });
}

/** Deleting takes it off every project's quick filters and shares too. */
export async function deleteFilter(database: Database, actor: Actor | null, filterId: string): Promise<void> {
  await withTransaction(database, async (tx) => {
    const owner = await requireUser(tx, actor);
    const row = await owned(tx, owner, filterId);
    await tx.delete(savedFilters).where(eq(savedFilters.id, row.id));
  });
}

/** Where a person may share: groups and SBUs they belong to, projects they can browse (D21). */
export async function shareTargets(database: Database, actor: Actor | null) {
  return withTransaction(database, async (tx) => {
    const owner = await requireUser(tx, actor);
    return targetsOf(tx, owner);
  });
}

async function targetsOf(tx: Transaction, owner: AuthorizedUser) {
  const me = user(owner.id);
  const [groupRows, sbuRows, projectRows] = await Promise.all([
    tx
      .select({ id: groups.id, name: groups.name })
      .from(groups)
      .where(and(eq(groups.organizationId, owner.organizationId), inGroup(sql`${groups.id}`, me)))
      .orderBy(asc(sql`lower(${groups.name})`)),
    tx
      .select({ id: sbus.id, name: sbus.name })
      .from(sbus)
      .where(
        and(
          eq(sbus.organizationId, owner.organizationId),
          sql`exists (select 1 from sbu_memberships m where m.sbu_id = ${sbus.id} and m.user_id = ${me})`,
        ),
      )
      .orderBy(asc(sql`lower(${sbus.name})`)),
    tx
      .select({ id: projects.id, name: projects.name, key: projects.key })
      .from(projects)
      .where(
        and(
          eq(projects.organizationId, owner.organizationId),
          projectFilter(owner.id, "project.browse"),
          isNull(projects.archivedAt),
        ),
      )
      .orderBy(asc(projects.key)),
  ]);
  return { groups: groupRows, sbus: sbuRows, projects: projectRows };
}

/**
 * Replaces who the filter is shared with (D21), up to 50 in all. Each must be a group or SBU the
 * owner belongs to or a project they can browse; anything else refuses the whole change. Shares the
 * owner can no longer give are kept only if they are being kept as they were.
 */
export async function setFilterShares(
  database: Database,
  actor: Actor | null,
  input: { filterId: string; groupIds: string[]; sbuIds: string[]; projectIds: string[]; expectedVersion: number },
): Promise<void> {
  const groupIds = [...new Set(input.groupIds)];
  const sbuIds = [...new Set(input.sbuIds)];
  const projectIds = [...new Set(input.projectIds)];
  await withTransaction(database, async (tx) => {
    const owner = await requireUser(tx, actor);
    const row = await owned(tx, owner, input.filterId);
    if (groupIds.length + sbuIds.length + projectIds.length > MAX_SHARES) throw new AppError("validation_failed");
    if (row.version !== input.expectedVersion) throw new AppError("conflict");
    const current = await sharesOf(tx, row.id);
    const me = user(owner.id);
    const newGroups = groupIds.filter((id) => !current.groups.some((share) => share.id === id));
    const newSbus = sbuIds.filter((id) => !current.sbus.some((share) => share.id === id));
    const newProjects = projectIds.filter((id) => !current.projects.some((share) => share.id === id));
    const allowed = async (ids: string[], check: (ids: string[]) => Promise<{ id: string }[]>) =>
      ids.length === 0 || (await check(ids)).length === ids.length;
    const ok =
      (await allowed(newGroups, (ids) =>
        tx
          .select({ id: groups.id })
          .from(groups)
          .where(and(inArray(groups.id, ids), eq(groups.organizationId, owner.organizationId), inGroup(sql`${groups.id}`, me))),
      )) &&
      (await allowed(newSbus, (ids) =>
        tx
          .select({ id: sbus.id })
          .from(sbus)
          .where(
            and(
              inArray(sbus.id, ids),
              eq(sbus.organizationId, owner.organizationId),
              sql`exists (select 1 from sbu_memberships m where m.sbu_id = ${sbus.id} and m.user_id = ${me})`,
            ),
          ),
      )) &&
      (await allowed(newProjects, (ids) =>
        tx
          .select({ id: projects.id })
          .from(projects)
          .where(
            and(
              inArray(projects.id, ids),
              eq(projects.organizationId, owner.organizationId),
              holdsOnProject(me, sql`${projects.id}`, "project.browse"),
            ),
          ),
      ));
    if (!ok) throw new AppError("validation_failed");

    await tx.delete(savedFilterShares).where(eq(savedFilterShares.filterId, row.id));
    const values = [
      ...groupIds.map((groupId) => ({ groupId })),
      ...sbuIds.map((sbuId) => ({ sbuId })),
      ...projectIds.map((projectId) => ({ projectId })),
    ].map((target) => ({ organizationId: owner.organizationId, filterId: row.id, ...target }));
    if (values.length > 0) await tx.insert(savedFilterShares).values(values);
    // A project no longer shared with drops the filter from its quick filters (D22).
    await tx
      .delete(projectQuickFilters)
      .where(
        and(
          eq(projectQuickFilters.filterId, row.id),
          projectIds.length > 0 ? notInArray(projectQuickFilters.projectId, projectIds) : undefined,
        ),
      );
    await tx
      .update(savedFilters)
      .set({ version: sql`${savedFilters.version} + 1`, updatedAt: sql`now()` })
      .where(eq(savedFilters.id, row.id));
  });
}

/**
 * Saves a copy of a filter the reader can open as their own, private (D21). Not of one that names
 * something hidden from them, whose text they can't see (C4).
 */
export async function copyFilter(
  database: Database,
  actor: Actor | null,
  input: { filterId: string; name: string },
): Promise<string> {
  return withTransaction(database, async (tx) => {
    const reader = await requireUser(tx, actor);
    const source = await readable(tx, reader, input.filterId);
    const name = cleanName(input.name);
    if (source.ownerUserId !== reader.id && (await hidesReferences(tx, reader, source.query))) {
      throw new AppError("forbidden");
    }
    await lockOwner(tx, reader);
    const [{ total }] = await tx.select({ total: count() }).from(savedFilters).where(eq(savedFilters.ownerUserId, reader.id));
    if (total >= MAX_SAVED_FILTERS) throw new AppError("conflict");
    if (await nameTaken(tx, reader.id, name)) throw new AppError("conflict");
    const [created] = await tx
      .insert(savedFilters)
      .values({
        organizationId: reader.organizationId,
        ownerUserId: reader.id,
        name,
        query: source.query,
        columns: parseColumns(source.columns),
      })
      .returning({ id: savedFilters.id });
    return created.id;
  });
}

/** Filters shared with a project, which may be its quick filters (D22). */
function sharedWithProject(projectId: string): SQL {
  return sql`exists (select 1 from saved_filter_shares s where s.filter_id = ${savedFilters.id} and s.project_id = ${projectId})`;
}

export type QuickFilterView = { id: string; name: string; error: string | null };

/**
 * A project's quick filters for a reader who can browse it (D22), in order, with the conditions of
 * those chosen, each compiled leniently under the reader's own access. One with a mistake is offered
 * disabled, and its error shown only to people who administer the project.
 */
export async function quickFilterConditions(
  tx: Transaction,
  reader: AuthorizedUser,
  project: { id: string },
  chosen: readonly string[],
  administers: boolean,
): Promise<{ quickFilters: QuickFilterView[]; conditions: SQL[] }> {
  const rows = await tx
    .select({ id: savedFilters.id, name: savedFilters.name, query: savedFilters.query })
    .from(projectQuickFilters)
    .innerJoin(savedFilters, eq(savedFilters.id, projectQuickFilters.filterId))
    .where(and(eq(projectQuickFilters.projectId, project.id), sharedWithProject(project.id)))
    .orderBy(asc(projectQuickFilters.position));
  const quickFilters: QuickFilterView[] = [];
  const conditions: SQL[] = [];
  const context = rows.length > 0 ? await filterContext(tx, reader, true) : null;
  for (const row of rows) {
    let compiled: CompiledFilter | null = null;
    let error: string | null = null;
    try {
      compiled = await compileFilter(context!, row.query);
    } catch (caught) {
      if (!(caught instanceof FilterError)) throw caught;
      error = administers ? caught.message : "This filter can't run now";
    }
    quickFilters.push({ id: row.id, name: row.name, error });
    if (compiled && chosen.includes(row.id)) conditions.push(sql`(${compiled.where})`);
  }
  return { quickFilters, conditions };
}

/** What a project's admins choose from (D22): the filters shared with it, and those chosen. */
export async function getQuickFilterSettings(database: Database, actor: Actor | null, projectKey: string) {
  return withTransaction(database, async (tx) => {
    const { project } = await requireProjectPermission(tx, actor, { key: projectKey }, "project.administer");
    const offered = await tx
      .select({ id: savedFilters.id, name: savedFilters.name, ownerName: users.name })
      .from(savedFilters)
      .innerJoin(users, eq(users.id, savedFilters.ownerUserId))
      .where(sharedWithProject(project.id))
      .orderBy(asc(sql`lower(${savedFilters.name})`), asc(savedFilters.id));
    const chosen = await tx
      .select({ filterId: projectQuickFilters.filterId })
      .from(projectQuickFilters)
      .where(eq(projectQuickFilters.projectId, project.id))
      .orderBy(asc(projectQuickFilters.position));
    return {
      project: { id: project.id, key: project.key, name: project.name },
      offered,
      chosen: chosen.map((row) => row.filterId).filter((id) => offered.some((filter) => filter.id === id)),
    };
  });
}

/** Sets a project's quick filters, in order, from those shared with it (D22). */
export async function setQuickFilters(
  database: Database,
  actor: Actor | null,
  input: { projectId: string; filterIds: string[] },
): Promise<void> {
  const filterIds = [...new Set(input.filterIds)];
  await withTransaction(database, async (tx) => {
    const { project } = await requireProjectPermission(tx, actor, { id: input.projectId }, "project.administer", {
      lock: true,
    });
    if (filterIds.length > MAX_QUICK_FILTERS) throw new AppError("validation_failed");
    if (filterIds.length > 0) {
      const shared = await tx
        .select({ id: savedFilters.id })
        .from(savedFilters)
        .where(and(inArray(savedFilters.id, filterIds), sharedWithProject(project.id)));
      if (shared.length !== filterIds.length) throw new AppError("validation_failed");
    }
    await tx.delete(projectQuickFilters).where(eq(projectQuickFilters.projectId, project.id));
    if (filterIds.length > 0) {
      await tx
        .insert(projectQuickFilters)
        .values(filterIds.map((filterId, position) => ({ projectId: project.id, filterId, position })));
    }
  });
}
