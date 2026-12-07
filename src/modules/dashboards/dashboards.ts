import { and, asc, count, eq, inArray, sql } from "drizzle-orm";

import type { Database } from "@/db";
import { dashboardGadgets, dashboards, dashboardShares, groups, projects, savedFilters, sbus, users } from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import { withTransaction, type Transaction } from "@/infrastructure/transactions/with-transaction";
import { MAX_SHARES } from "@/modules/filters/saved-filter-rules";
import { announceUserChange } from "@/modules/live-updates/live-events";
import { requireUser, type Actor, type AuthorizedUser } from "@/modules/permissions/authorize";
import { readableDashboard, readableFilter } from "@/modules/permissions/filter-access";
import { holdsOnProject, inGroup } from "@/modules/permissions/project-access";

import {
  foldColumn,
  LAYOUTS,
  MAX_DASHBOARDS,
  MAX_GADGETS,
  moveGadget,
  normalizeDashboardDescription,
  normalizeDashboardName,
  parseGadget,
  type AnyGadget,
  type Layout,
} from "./dashboard-rules";

/**
 * Dashboards (14.2, Phase 16 D14 to D18): a person's gadgets in columns, private unless shared like a
 * saved filter (D15). Only the owner changes one; anyone it's shared with can copy it. Nothing here
 * is audited (D31), and a note's text is never logged.
 */

type DashboardRow = typeof dashboards.$inferSelect;
const me = (id: string) => sql`${id}::uuid`;

/** A dashboard the reader may open, locked for a change when asked. Hidden and missing alike. */
async function readable(tx: Transaction, reader: AuthorizedUser, dashboardId: string, lock = false): Promise<DashboardRow> {
  const query = tx
    .select()
    .from(dashboards)
    .where(
      and(eq(dashboards.id, dashboardId), eq(dashboards.organizationId, reader.organizationId), readableDashboard(reader.id)),
    )
    .$dynamic();
  const [row] = lock ? await query.for("update") : await query;
  if (!row) throw new AppError("not_found");
  return row;
}

/** The reader's own dashboard. Someone else's, shared or not, is not found to them for changes. */
async function owned(tx: Transaction, owner: AuthorizedUser, dashboardId: string, expectedVersion?: number): Promise<DashboardRow> {
  const row = await readable(tx, owner, dashboardId, true);
  if (row.ownerUserId !== owner.id) throw new AppError("not_found");
  if (expectedVersion !== undefined && row.version !== expectedVersion) throw new AppError("conflict");
  return row;
}

async function touch(tx: Transaction, row: DashboardRow): Promise<void> {
  await tx
    .update(dashboards)
    .set({ version: sql`${dashboards.version} + 1`, updatedAt: sql`now()` })
    .where(eq(dashboards.id, row.id));
  // The owner's other open tabs refresh (D30). IDs only, after commit.
  await announceUserChange(tx, { userId: row.ownerUserId, change: "dashboards" });
}

function cleanName(input: string): string {
  const name = normalizeDashboardName(input);
  if (name === null) throw new AppError("validation_failed");
  return name;
}

function cleanDescription(input: string): string {
  const description = normalizeDashboardDescription(input);
  if (description === null) throw new AppError("validation_failed");
  return description;
}

function cleanLayout(input: number): Layout {
  if (!(LAYOUTS as readonly number[]).includes(input)) throw new AppError("validation_failed");
  return input as Layout;
}

async function nameTaken(tx: Transaction, ownerId: string, name: string, except?: string): Promise<boolean> {
  const [row] = await tx
    .select({ total: count() })
    .from(dashboards)
    .where(
      and(
        eq(dashboards.ownerUserId, ownerId),
        sql`lower(${dashboards.name}) = lower(${name})`,
        except ? sql`${dashboards.id} <> ${except}` : undefined,
      ),
    );
  return row.total > 0;
}

/** One person's dashboards are counted under a lock on them, so two creations can't pass the limit. */
async function lockOwner(tx: Transaction, owner: AuthorizedUser): Promise<void> {
  await tx.select({ id: users.id }).from(users).where(eq(users.id, owner.id)).for("update");
  const [{ total }] = await tx.select({ total: count() }).from(dashboards).where(eq(dashboards.ownerUserId, owner.id));
  if (total >= MAX_DASHBOARDS) throw new AppError("conflict");
}

/** My dashboards and Shared with me (D16), by name. */
export async function listDashboards(database: Database, actor: Actor | null) {
  return withTransaction(database, async (tx) => {
    const reader = await requireUser(tx, actor);
    const rows = await tx
      .select({
        id: dashboards.id,
        name: dashboards.name,
        description: dashboards.description,
        ownerUserId: dashboards.ownerUserId,
        ownerName: users.name,
        updatedAt: dashboards.updatedAt,
        shares: sql<number>`(select count(*)::int from dashboard_shares s where s.dashboard_id = ${dashboards.id})`,
        gadgets: sql<number>`(select count(*)::int from dashboard_gadgets g where g.dashboard_id = ${dashboards.id})`,
      })
      .from(dashboards)
      .innerJoin(users, eq(users.id, dashboards.ownerUserId))
      .where(and(eq(dashboards.organizationId, reader.organizationId), readableDashboard(reader.id)))
      .orderBy(asc(sql`lower(${dashboards.name})`), asc(dashboards.id));
    return {
      mine: rows
        .filter((row) => row.ownerUserId === reader.id)
        .map(({ id, name, description, updatedAt, shares, gadgets }) => ({ id, name, description, updatedAt, gadgets, shared: shares > 0 })),
      shared: rows
        .filter((row) => row.ownerUserId !== reader.id)
        .map(({ id, name, description, ownerName, updatedAt, gadgets }) => ({ id, name, description, ownerName, updatedAt, gadgets })),
      limit: MAX_DASHBOARDS,
    };
  });
}

/** Who a dashboard is shared with, by name, for its owner. */
async function sharesOf(tx: Transaction, dashboardId: string) {
  const rows = await tx
    .select({
      groupId: dashboardShares.groupId,
      sbuId: dashboardShares.sbuId,
      projectId: dashboardShares.projectId,
      groupName: groups.name,
      sbuName: sbus.name,
      projectName: projects.name,
      projectKey: projects.key,
    })
    .from(dashboardShares)
    .leftJoin(groups, eq(groups.id, dashboardShares.groupId))
    .leftJoin(sbus, eq(sbus.id, dashboardShares.sbuId))
    .leftJoin(projects, eq(projects.id, dashboardShares.projectId))
    .where(eq(dashboardShares.dashboardId, dashboardId));
  return {
    groups: rows.flatMap((row) => (row.groupId ? [{ id: row.groupId, name: row.groupName ?? "" }] : [])),
    sbus: rows.flatMap((row) => (row.sbuId ? [{ id: row.sbuId, name: row.sbuName ?? "" }] : [])),
    projects: rows.flatMap((row) =>
      row.projectId ? [{ id: row.projectId, name: row.projectName ?? "", key: row.projectKey ?? "" }] : [],
    ),
  };
}

export type DashboardGadget = {
  id: string;
  column: number;
  position: number;
  /** Settings only for the owner, who edits them; others see what each gadget shows them (D17). */
  gadget: AnyGadget | null;
  type: AnyGadget["type"];
};

/** A dashboard's details and gadgets for a reader (D16). What each gadget shows is read separately. */
export async function getDashboard(database: Database, actor: Actor | null, dashboardId: string) {
  return withTransaction(database, async (tx) => {
    const reader = await requireUser(tx, actor);
    const row = await readable(tx, reader, dashboardId);
    const mine = row.ownerUserId === reader.id;
    const [owner] = await tx.select({ name: users.name }).from(users).where(eq(users.id, row.ownerUserId));
    const gadgets = await tx
      .select()
      .from(dashboardGadgets)
      .where(eq(dashboardGadgets.dashboardId, row.id))
      .orderBy(asc(dashboardGadgets.column), asc(dashboardGadgets.position), asc(dashboardGadgets.createdAt));
    return {
      id: row.id,
      name: row.name,
      description: row.description,
      layout: row.layout as Layout,
      version: row.version,
      mine,
      ownerName: owner?.name ?? "",
      shares: mine ? await sharesOf(tx, row.id) : null,
      gadgets: gadgets.map(
        (gadget): DashboardGadget => ({
          id: gadget.id,
          column: foldColumn(gadget.column, row.layout as Layout),
          position: gadget.position,
          type: gadget.type,
          gadget: mine ? parseGadget(gadget.type, gadget.settings) : null,
        }),
      ),
    };
  });
}

/** Creates a private dashboard (D14). */
export async function createDashboard(
  database: Database,
  actor: Actor | null,
  input: { name: string; description: string; layout: number },
): Promise<string> {
  return withTransaction(database, async (tx) => {
    const owner = await requireUser(tx, actor);
    const name = cleanName(input.name);
    const description = cleanDescription(input.description);
    const layout = cleanLayout(input.layout);
    await lockOwner(tx, owner);
    if (await nameTaken(tx, owner.id, name)) throw new AppError("conflict");
    const [created] = await tx
      .insert(dashboards)
      .values({ organizationId: owner.organizationId, ownerUserId: owner.id, name, description, layout })
      .returning({ id: dashboards.id });
    await announceUserChange(tx, { userId: owner.id, change: "dashboards" });
    return created.id;
  });
}

/** The owner renames, describes or changes the columns. Gadgets past the new count fold into the last. */
export async function updateDashboard(
  database: Database,
  actor: Actor | null,
  input: { dashboardId: string; name: string; description: string; layout: number; expectedVersion: number },
): Promise<void> {
  await withTransaction(database, async (tx) => {
    const owner = await requireUser(tx, actor);
    const row = await owned(tx, owner, input.dashboardId, input.expectedVersion);
    const name = cleanName(input.name);
    const description = cleanDescription(input.description);
    const layout = cleanLayout(input.layout);
    if (await nameTaken(tx, owner.id, name, row.id)) throw new AppError("conflict");
    if (layout < row.layout) {
      const gadgets = await tx
        .select({ id: dashboardGadgets.id, column: dashboardGadgets.column, position: dashboardGadgets.position })
        .from(dashboardGadgets)
        .where(eq(dashboardGadgets.dashboardId, row.id));
      // Folded gadgets go after those already in the last column, in their order.
      const folded = gadgets
        .map((gadget) => ({ ...gadget, column: foldColumn(gadget.column, layout), from: gadget.column }))
        .sort((a, b) => a.column - b.column || a.from - b.from || a.position - b.position);
      await renumber(tx, folded);
    }
    await tx.update(dashboards).set({ name, description, layout }).where(eq(dashboards.id, row.id));
    await touch(tx, row);
  });
}

/** Writes each gadget's column and its order within it, numbered from 0. */
async function renumber(tx: Transaction, gadgets: readonly { id: string; column: number }[]): Promise<void> {
  const next = new Map<number, number>();
  for (const gadget of gadgets) {
    const position = next.get(gadget.column) ?? 0;
    next.set(gadget.column, position + 1);
    await tx.update(dashboardGadgets).set({ column: gadget.column, position }).where(eq(dashboardGadgets.id, gadget.id));
  }
}

export async function deleteDashboard(database: Database, actor: Actor | null, input: { dashboardId: string }): Promise<void> {
  await withTransaction(database, async (tx) => {
    const owner = await requireUser(tx, actor);
    const row = await owned(tx, owner, input.dashboardId);
    await tx.delete(dashboards).where(eq(dashboards.id, row.id));
    await announceUserChange(tx, { userId: owner.id, change: "dashboards" });
  });
}

/** Copies a dashboard the reader can open, with its gadgets, as their own private one (D15). */
export async function copyDashboard(
  database: Database,
  actor: Actor | null,
  input: { dashboardId: string; name: string },
): Promise<string> {
  return withTransaction(database, async (tx) => {
    const reader = await requireUser(tx, actor);
    const source = await readable(tx, reader, input.dashboardId);
    const name = cleanName(input.name);
    await lockOwner(tx, reader);
    if (await nameTaken(tx, reader.id, name)) throw new AppError("conflict");
    const [created] = await tx
      .insert(dashboards)
      .values({
        organizationId: reader.organizationId,
        ownerUserId: reader.id,
        name,
        description: source.description,
        layout: source.layout,
      })
      .returning({ id: dashboards.id });
    const gadgets = await tx.select().from(dashboardGadgets).where(eq(dashboardGadgets.dashboardId, source.id));
    if (gadgets.length > 0) {
      await tx.insert(dashboardGadgets).values(
        gadgets.map((gadget) => ({
          organizationId: reader.organizationId,
          dashboardId: created.id,
          type: gadget.type,
          column: gadget.column,
          position: gadget.position,
          settings: gadget.settings,
        })),
      );
    }
    await announceUserChange(tx, { userId: reader.id, change: "dashboards" });
    return created.id;
  });
}

/**
 * Replaces who the dashboard is shared with (D15), as `setFilterShares`: up to 50, each a group or
 * SBU the owner belongs to or a project they can browse; shares they can no longer give are kept
 * only as they were.
 */
export async function setDashboardShares(
  database: Database,
  actor: Actor | null,
  input: { dashboardId: string; groupIds: string[]; sbuIds: string[]; projectIds: string[]; expectedVersion: number },
): Promise<void> {
  const groupIds = [...new Set(input.groupIds)];
  const sbuIds = [...new Set(input.sbuIds)];
  const projectIds = [...new Set(input.projectIds)];
  await withTransaction(database, async (tx) => {
    const owner = await requireUser(tx, actor);
    const row = await owned(tx, owner, input.dashboardId, input.expectedVersion);
    if (groupIds.length + sbuIds.length + projectIds.length > MAX_SHARES) throw new AppError("validation_failed");
    const current = await sharesOf(tx, row.id);
    const user = me(owner.id);
    const fresh = <T extends { id: string }>(ids: string[], kept: T[]) => ids.filter((id) => !kept.some((share) => share.id === id));
    const allowed = async (ids: string[], check: (ids: string[]) => Promise<{ id: string }[]>) =>
      ids.length === 0 || (await check(ids)).length === ids.length;
    const ok =
      (await allowed(fresh(groupIds, current.groups), (ids) =>
        tx
          .select({ id: groups.id })
          .from(groups)
          .where(and(inArray(groups.id, ids), eq(groups.organizationId, owner.organizationId), inGroup(sql`${groups.id}`, user))),
      )) &&
      (await allowed(fresh(sbuIds, current.sbus), (ids) =>
        tx
          .select({ id: sbus.id })
          .from(sbus)
          .where(
            and(
              inArray(sbus.id, ids),
              eq(sbus.organizationId, owner.organizationId),
              sql`exists (select 1 from sbu_memberships m where m.sbu_id = ${sbus.id} and m.user_id = ${user})`,
            ),
          ),
      )) &&
      (await allowed(fresh(projectIds, current.projects), (ids) =>
        tx
          .select({ id: projects.id })
          .from(projects)
          .where(
            and(
              inArray(projects.id, ids),
              eq(projects.organizationId, owner.organizationId),
              holdsOnProject(user, sql`${projects.id}`, "project.browse"),
            ),
          ),
      ));
    if (!ok) throw new AppError("validation_failed");
    await tx.delete(dashboardShares).where(eq(dashboardShares.dashboardId, row.id));
    const values = [
      ...groupIds.map((groupId) => ({ groupId })),
      ...sbuIds.map((sbuId) => ({ sbuId })),
      ...projectIds.map((projectId) => ({ projectId })),
    ].map((target) => ({ organizationId: owner.organizationId, dashboardId: row.id, ...target }));
    if (values.length > 0) await tx.insert(dashboardShares).values(values);
    await touch(tx, row);
  });
}

/**
 * Whether the owner may choose a gadget's source now (D17): a project they can browse, a filter they
 * can open. Saved settings are rechecked for each viewer when the gadget runs.
 */
async function checkSources(tx: Transaction, owner: AuthorizedUser, gadget: AnyGadget): Promise<void> {
  const projectIds: string[] = [];
  const filterIds: string[] = [];
  const settings = gadget.settings as Record<string, unknown>;
  const source = settings.source as { kind: string; projectId?: string; filterId?: string; projectIds?: string[] } | undefined;
  if (source?.kind === "project" && source.projectId) projectIds.push(source.projectId);
  if (source?.kind === "projects" && source.projectIds) projectIds.push(...source.projectIds);
  if (source?.kind === "filter" && source.filterId) filterIds.push(source.filterId);
  if (gadget.type === "sprint-burndown") projectIds.push(gadget.settings.projectId);
  const unique = [...new Set(projectIds)];
  if (unique.length > 0) {
    const rows = await tx
      .select({ id: projects.id, template: projects.template })
      .from(projects)
      .where(
        and(
          inArray(projects.id, unique),
          eq(projects.organizationId, owner.organizationId),
          holdsOnProject(me(owner.id), sql`${projects.id}`, "project.browse"),
        ),
      );
    if (rows.length !== unique.length) throw new AppError("validation_failed");
    if (gadget.type === "sprint-burndown" && rows[0].template !== "scrum") throw new AppError("validation_failed");
  }
  if (filterIds.length > 0) {
    const rows = await tx
      .select({ id: savedFilters.id })
      .from(savedFilters)
      .where(and(inArray(savedFilters.id, filterIds), eq(savedFilters.organizationId, owner.organizationId), readableFilter(owner.id)));
    if (rows.length !== filterIds.length) throw new AppError("validation_failed");
  }
}

function cleanGadget(type: string, settings: unknown): AnyGadget {
  const gadget = parseGadget(type, settings);
  if (!gadget) throw new AppError("validation_failed");
  return gadget;
}

/** Adds a gadget at the end of its shortest column (D16, D18), up to 20. */
export async function addGadget(
  database: Database,
  actor: Actor | null,
  input: { dashboardId: string; type: string; settings: unknown; expectedVersion: number },
): Promise<string> {
  return withTransaction(database, async (tx) => {
    const owner = await requireUser(tx, actor);
    const row = await owned(tx, owner, input.dashboardId, input.expectedVersion);
    const gadget = cleanGadget(input.type, input.settings);
    await checkSources(tx, owner, gadget);
    const existing = await tx
      .select({ column: dashboardGadgets.column })
      .from(dashboardGadgets)
      .where(eq(dashboardGadgets.dashboardId, row.id));
    if (existing.length >= MAX_GADGETS) throw new AppError("conflict");
    const sizes = Array.from({ length: row.layout }, (_, column) => existing.filter((g) => foldColumn(g.column, row.layout as Layout) === column).length);
    const column = sizes.indexOf(Math.min(...sizes));
    const [created] = await tx
      .insert(dashboardGadgets)
      .values({
        organizationId: owner.organizationId,
        dashboardId: row.id,
        type: gadget.type,
        column,
        position: sizes[column],
        settings: gadget.settings,
      })
      .returning({ id: dashboardGadgets.id });
    await touch(tx, row);
    return created.id;
  });
}

async function ownedGadget(tx: Transaction, owner: AuthorizedUser, gadgetId: string, expectedVersion: number) {
  const [found] = await tx
    .select({ dashboardId: dashboardGadgets.dashboardId })
    .from(dashboardGadgets)
    .where(eq(dashboardGadgets.id, gadgetId));
  if (!found) throw new AppError("not_found");
  const row = await owned(tx, owner, found.dashboardId);
  const [gadget] = await tx.select().from(dashboardGadgets).where(eq(dashboardGadgets.id, gadgetId)).for("update");
  if (row.version !== expectedVersion) throw new AppError("conflict");
  return { row, gadget };
}

/** Changes a gadget's settings (D18). Its type stays. */
export async function updateGadget(
  database: Database,
  actor: Actor | null,
  input: { gadgetId: string; settings: unknown; expectedVersion: number },
): Promise<void> {
  await withTransaction(database, async (tx) => {
    const owner = await requireUser(tx, actor);
    const { row, gadget } = await ownedGadget(tx, owner, input.gadgetId, input.expectedVersion);
    const parsed = cleanGadget(gadget.type, input.settings);
    await checkSources(tx, owner, parsed);
    await tx
      .update(dashboardGadgets)
      .set({ settings: parsed.settings, version: sql`${dashboardGadgets.version} + 1` })
      .where(eq(dashboardGadgets.id, gadget.id));
    await touch(tx, row);
  });
}

export async function removeGadget(
  database: Database,
  actor: Actor | null,
  input: { gadgetId: string; expectedVersion: number },
): Promise<void> {
  await withTransaction(database, async (tx) => {
    const owner = await requireUser(tx, actor);
    const { row, gadget } = await ownedGadget(tx, owner, input.gadgetId, input.expectedVersion);
    await tx.delete(dashboardGadgets).where(eq(dashboardGadgets.id, gadget.id));
    const rest = await tx
      .select({ id: dashboardGadgets.id, column: dashboardGadgets.column })
      .from(dashboardGadgets)
      .where(eq(dashboardGadgets.dashboardId, row.id))
      .orderBy(asc(dashboardGadgets.column), asc(dashboardGadgets.position));
    await renumber(tx, rest);
    await touch(tx, row);
  });
}

/** Moves a gadget to a column and a place in it, by drag or Move buttons (D16). */
export async function moveGadgetTo(
  database: Database,
  actor: Actor | null,
  input: { gadgetId: string; column: number; index: number; expectedVersion: number },
): Promise<void> {
  await withTransaction(database, async (tx) => {
    const owner = await requireUser(tx, actor);
    const { row } = await ownedGadget(tx, owner, input.gadgetId, input.expectedVersion);
    if (!Number.isInteger(input.column) || input.column < 0 || input.column >= row.layout || !Number.isInteger(input.index)) {
      throw new AppError("validation_failed");
    }
    const gadgets = (
      await tx
        .select({ id: dashboardGadgets.id, column: dashboardGadgets.column, position: dashboardGadgets.position })
        .from(dashboardGadgets)
        .where(eq(dashboardGadgets.dashboardId, row.id))
    ).map((gadget) => ({ ...gadget, column: foldColumn(gadget.column, row.layout as Layout) }));
    for (const place of moveGadget(gadgets, input.gadgetId, { column: input.column, index: input.index })) {
      await tx
        .update(dashboardGadgets)
        .set({ column: place.column, position: place.position })
        .where(eq(dashboardGadgets.id, place.id));
    }
    await touch(tx, row);
  });
}
