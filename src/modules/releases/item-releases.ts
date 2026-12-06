import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";

import { projectComponents, projectVersions, users, workItemComponents, workItemVersions } from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import type { Transaction } from "@/infrastructure/transactions/with-transaction";
import { holdsOnItem } from "@/modules/permissions/item-access";
import type { IdListField, ItemLevel } from "@/modules/work-items/item-rules";

import {
  compareNames,
  compareVersions,
  defaultAssignee,
  MAX_ITEM_COMPONENTS,
  MAX_ITEM_VERSIONS,
  mayChooseVersion,
  normalizeIdList,
  type VersionKind,
  type VersionState,
} from "./release-rules";

/**
 * An item's components and versions (2.3, 13.2, Phase 15 D4, D10 to D13): read, chosen and
 * written for the item commands. Values are sorted ID lists; a subtask has no versions of its own
 * and shows its parent's (D11). No access checks here: the item commands have made them.
 */

export const KIND_OF: Record<Exclude<IdListField, "components">, VersionKind> = {
  fixVersions: "fix",
  affectsVersions: "affects",
};

export type NamedComponent = { id: string; name: string };
export type NamedVersion = { id: string; name: string; state: VersionState };
export type ItemReleases = {
  components: NamedComponent[];
  fixVersions: NamedVersion[];
  affectsVersions: NamedVersion[];
};

const NONE: ItemReleases = { components: [], fixVersions: [], affectsVersions: [] };

/** One field's current IDs, sorted, as stored on the item itself. */
export async function itemListIds(tx: Transaction, itemId: string, field: IdListField): Promise<string[]> {
  const rows =
    field === "components"
      ? await tx
          .select({ id: workItemComponents.componentId })
          .from(workItemComponents)
          .where(eq(workItemComponents.itemId, itemId))
      : await tx
          .select({ id: workItemVersions.versionId })
          .from(workItemVersions)
          .where(and(eq(workItemVersions.itemId, itemId), eq(workItemVersions.kind, KIND_OF[field])));
  return rows.map((row) => row.id).sort();
}

/**
 * Components and versions of many items, by name, for the item screen and list columns. A
 * subtask's versions are its parent's (D11); pass each item's version owner in `versionOwners`.
 */
export async function readItemReleases(
  tx: Transaction,
  itemIds: readonly string[],
  versionOwners: ReadonlyMap<string, string> = new Map(),
): Promise<Map<string, ItemReleases>> {
  const result = new Map<string, ItemReleases>();
  if (itemIds.length === 0) return result;
  const owners = [...new Set(itemIds.map((id) => versionOwners.get(id) ?? id))];
  const components = await tx
    .select({ itemId: workItemComponents.itemId, id: projectComponents.id, name: projectComponents.name })
    .from(workItemComponents)
    .innerJoin(projectComponents, eq(projectComponents.id, workItemComponents.componentId))
    .where(inArray(workItemComponents.itemId, [...itemIds]));
  const versions = await tx
    .select({
      itemId: workItemVersions.itemId,
      kind: workItemVersions.kind,
      id: projectVersions.id,
      name: projectVersions.name,
      state: projectVersions.state,
      startDate: projectVersions.startDate,
      releaseDate: projectVersions.releaseDate,
    })
    .from(workItemVersions)
    .innerJoin(projectVersions, eq(projectVersions.id, workItemVersions.versionId))
    .where(inArray(workItemVersions.itemId, owners));
  for (const itemId of itemIds) {
    const owner = versionOwners.get(itemId) ?? itemId;
    const of = (kind: VersionKind) =>
      versions
        .filter((row) => row.itemId === owner && row.kind === kind)
        .sort(compareVersions)
        .map(({ id, name, state }) => ({ id, name, state }));
    result.set(itemId, {
      components: components
        .filter((row) => row.itemId === itemId)
        .sort(compareNames)
        .map(({ id, name }) => ({ id, name })),
      fixVersions: of("fix"),
      affectsVersions: of("affects"),
    });
  }
  return result;
}

/** One item's components and versions, a subtask's versions from its parent (D11). */
export async function itemReleases(
  tx: Transaction,
  item: { id: string; parentId: string | null },
  level: ItemLevel,
): Promise<ItemReleases> {
  const owners = new Map(level === "subtask" && item.parentId ? [[item.id, item.parentId]] : []);
  return (await readItemReleases(tx, [item.id], owners)).get(item.id) ?? NONE;
}

/**
 * What an item in the project may newly be given (D12): components, and versions that aren't
 * archived, in order. Everyone who can browse the project sees their names.
 */
export async function releaseChoices(tx: Transaction, projectId: string) {
  const components = await tx
    .select({ id: projectComponents.id, name: projectComponents.name })
    .from(projectComponents)
    .where(and(eq(projectComponents.projectId, projectId), isNull(projectComponents.deletedAt)))
    .orderBy(asc(sql`lower(${projectComponents.name})`), asc(projectComponents.name));
  const versions = (
    await tx
      .select({
        id: projectVersions.id,
        name: projectVersions.name,
        state: projectVersions.state,
        startDate: projectVersions.startDate,
        releaseDate: projectVersions.releaseDate,
      })
      .from(projectVersions)
      .where(
        and(
          eq(projectVersions.projectId, projectId),
          isNull(projectVersions.deletedAt),
          sql`${projectVersions.state} <> 'archived'`,
        ),
      )
  )
    .sort(compareVersions)
    .map(({ id, name, state }) => ({ id, name, state }));
  return { components, versions };
}

/**
 * Checks and writes one list on an item, as the item screen, the create form and bulk edit save it
 * (D4, D10 to D12). Returns the sorted list now stored. New entries must be of the item's project
 * and, for versions, not archived; ones already there stay even when archived. Rows newly named are
 * locked for share, so a deletion checking they are unused waits for this to commit.
 */
export async function writeItemList(
  tx: Transaction,
  item: { id: string; projectId: string },
  level: ItemLevel,
  field: IdListField,
  value: unknown,
  current: readonly string[],
): Promise<string[]> {
  const invalid = () => new AppError("validation_failed");
  const isVersions = field !== "components";
  const next = normalizeIdList(value, isVersions ? MAX_ITEM_VERSIONS : MAX_ITEM_COMPONENTS);
  if (!next) throw invalid();
  // Subtasks follow their parent's versions (D11).
  if (isVersions && level === "subtask" && next.length > 0) throw invalid();
  const added = next.filter((id) => !current.includes(id));
  const removed = current.filter((id) => !next.includes(id));
  if (added.length > 0) {
    const rows = isVersions
      ? await tx
          .select({ id: projectVersions.id, state: projectVersions.state })
          .from(projectVersions)
          .where(
            and(
              inArray(projectVersions.id, added),
              eq(projectVersions.projectId, item.projectId),
              isNull(projectVersions.deletedAt),
            ),
          )
          .for("share")
      : await tx
          .select({ id: projectComponents.id, state: sql<VersionState>`'unreleased'` })
          .from(projectComponents)
          .where(
            and(
              inArray(projectComponents.id, added),
              eq(projectComponents.projectId, item.projectId),
              isNull(projectComponents.deletedAt),
            ),
          )
          .for("share");
    if (rows.length !== added.length || rows.some((row) => !mayChooseVersion(row.state))) throw invalid();
  }
  if (field === "components") {
    if (removed.length > 0) {
      await tx
        .delete(workItemComponents)
        .where(and(eq(workItemComponents.itemId, item.id), inArray(workItemComponents.componentId, removed)));
    }
    if (added.length > 0) {
      await tx.insert(workItemComponents).values(added.map((componentId) => ({ itemId: item.id, componentId })));
    }
  } else {
    const kind = KIND_OF[field];
    if (removed.length > 0) {
      await tx
        .delete(workItemVersions)
        .where(
          and(
            eq(workItemVersions.itemId, item.id),
            eq(workItemVersions.kind, kind),
            inArray(workItemVersions.versionId, removed),
          ),
        );
    }
    if (added.length > 0) {
      await tx.insert(workItemVersions).values(added.map((versionId) => ({ itemId: item.id, versionId, kind })));
    }
  }
  return next;
}

/**
 * The default assignee a new item takes from its components (1.5, D3): the first by name whose
 * default assignee is active, can be assigned and can see the item. Null when none.
 */
export async function componentDefaultAssignee(
  tx: Transaction,
  itemId: string,
  componentIds: readonly string[],
): Promise<string | null> {
  if (componentIds.length === 0) return null;
  const rows = await tx
    .select({
      name: projectComponents.name,
      defaultAssigneeUserId: projectComponents.defaultAssigneeUserId,
    })
    .from(projectComponents)
    .where(and(inArray(projectComponents.id, [...componentIds]), sql`${projectComponents.defaultAssigneeUserId} is not null`));
  const people = [...new Set(rows.map((row) => row.defaultAssigneeUserId!))];
  if (people.length === 0) return null;
  const assignable = await tx
    .select({ id: users.id })
    .from(users)
    .where(
      and(
        inArray(users.id, people),
        eq(users.status, "active"),
        holdsOnItem(sql`${users.id}`, itemId, "items.be-assigned"),
      ),
    )
    .for("share");
  return defaultAssignee(rows, new Set(assignable.map((row) => row.id)));
}

/** Components' and versions' names by ID, deleted ones too, for history (D13). */
export async function releaseNames(
  tx: Transaction,
  ids: readonly string[],
): Promise<Map<string, { name: string; deleted: boolean }>> {
  const wanted = [...new Set(ids)];
  if (wanted.length === 0) return new Map();
  const components = await tx
    .select({ id: projectComponents.id, name: projectComponents.name, deletedAt: projectComponents.deletedAt })
    .from(projectComponents)
    .where(inArray(projectComponents.id, wanted));
  const versions = await tx
    .select({ id: projectVersions.id, name: projectVersions.name, deletedAt: projectVersions.deletedAt })
    .from(projectVersions)
    .where(inArray(projectVersions.id, wanted));
  return new Map(
    [...components, ...versions].map((row) => [row.id, { name: row.name, deleted: row.deletedAt !== null }]),
  );
}
