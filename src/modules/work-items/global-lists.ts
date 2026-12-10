import { and, asc, count, eq, ne, sql } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";

import type { Database } from "@/db";
import { linkTypes, priorities, resolutions } from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import { updateVersioned } from "@/infrastructure/transactions/update-versioned";
import { withTransaction, type Transaction } from "@/infrastructure/transactions/with-transaction";
import { writeAuditEvent } from "@/modules/auditing/write-audit-event";
import { requirePermission, type Actor, type AuthorizedUser } from "@/modules/permissions/authorize";

import {
  MAX_LINK_TYPES,
  MAX_PRIORITIES,
  MAX_RESOLUTIONS,
  neighbourRank,
  normalizeLinkPhrase,
  normalizeListName,
  type GlobalList,
} from "./list-rules";

/**
 * The organization's priorities, resolutions and link types, edited by people with `lists.manage`
 * (16.2, Phase 20 D1 to D7). Nothing is deleted: items, history and links keep pointing at what they
 * chose. Archived entries stay readable, and aren't offered for new choices.
 */

const RANKED = {
  priority: { table: priorities, max: MAX_PRIORITIES, targetType: "priority" },
  resolution: { table: resolutions, max: MAX_RESOLUTIONS, targetType: "resolution" },
} as const;
type Ranked = keyof typeof RANKED;

const TEMPORARY_RANK = 1_000_000;

async function authorize(tx: Transaction, actor: Actor | null): Promise<AuthorizedUser> {
  return requirePermission(tx, actor, "lists.manage");
}

async function audit(
  tx: Transaction,
  user: AuthorizedUser,
  actor: Actor | null,
  event: "lists.created" | "lists.changed" | "lists.reordered" | "lists.default-changed" | "lists.archived" | "lists.restored",
  list: GlobalList,
  id: string,
) {
  await writeAuditEvent(tx, {
    organizationId: user.organizationId,
    actor: { type: "user", userId: user.id },
    requestId: actor?.requestId,
    event,
    target: { type: list.replace("-", "_"), id },
    details: { list },
  });
}

/** All entries, archived ones last within their order, for the admin screens. */
export async function listPriorities(database: Database, actor: Actor | null) {
  return withTransaction(database, async (tx) => {
    const user = await authorize(tx, actor);
    return tx
      .select({
        id: priorities.id,
        name: priorities.name,
        rank: priorities.rank,
        isDefault: priorities.isDefault,
        archived: sql<boolean>`${priorities.archivedAt} is not null`,
        version: priorities.version,
      })
      .from(priorities)
      .where(eq(priorities.organizationId, user.organizationId))
      .orderBy(asc(priorities.rank));
  });
}

export async function listResolutionsForAdmin(database: Database, actor: Actor | null) {
  return withTransaction(database, async (tx) => {
    const user = await authorize(tx, actor);
    return tx
      .select({
        id: resolutions.id,
        name: resolutions.name,
        rank: resolutions.rank,
        isDefault: resolutions.isDefault,
        archived: sql<boolean>`${resolutions.archivedAt} is not null`,
        version: resolutions.version,
      })
      .from(resolutions)
      .where(eq(resolutions.organizationId, user.organizationId))
      .orderBy(asc(resolutions.rank));
  });
}

export async function listLinkTypesForAdmin(database: Database, actor: Actor | null) {
  return withTransaction(database, async (tx) => {
    const user = await authorize(tx, actor);
    return tx
      .select({
        id: linkTypes.id,
        builtIn: linkTypes.builtIn,
        name: linkTypes.name,
        outward: linkTypes.outward,
        inward: linkTypes.inward,
        symmetric: linkTypes.symmetric,
        archived: sql<boolean>`${linkTypes.archivedAt} is not null`,
        version: linkTypes.version,
      })
      .from(linkTypes)
      .where(eq(linkTypes.organizationId, user.organizationId))
      .orderBy(asc(linkTypes.createdAt), asc(linkTypes.name));
  });
}

/** Typed loosely: the two ranked tables have the same columns this code uses. */
type RankedTable = PgTable & {
  id: typeof priorities.id;
  organizationId: typeof priorities.organizationId;
  name: typeof priorities.name;
  rank: typeof priorities.rank;
  isDefault: typeof priorities.isDefault;
  archivedAt: typeof priorities.archivedAt;
  version: typeof priorities.version;
};

function rankedTable(list: Ranked): RankedTable {
  return RANKED[list].table as unknown as RankedTable;
}

async function loadEntry(tx: Transaction, user: AuthorizedUser, list: Ranked, id: string) {
  const table = rankedTable(list);
  const [row] = await tx
    .select({
      id: table.id,
      rank: table.rank,
      isDefault: table.isDefault,
      archivedAt: table.archivedAt,
    })
    .from(table)
    .where(and(eq(table.id, id), eq(table.organizationId, user.organizationId)))
    .for("update");
  if (!row) throw new AppError("not_found");
  return row;
}

async function assertRankedNameFree(
  tx: Transaction,
  user: AuthorizedUser,
  list: Ranked,
  name: string,
  exceptId?: string,
) {
  const table = rankedTable(list);
  const [taken] = await tx
    .select({ id: table.id })
    .from(table)
    .where(
      and(
        eq(table.organizationId, user.organizationId),
        sql`lower(${table.name}) = lower(${name})`,
        exceptId ? ne(table.id, exceptId) : undefined,
      ),
    );
  if (taken) throw new AppError("conflict");
}

/** A name as the server stores it, or a validation error. Forms check too, but never alone. */
function listName(input: string): string {
  const name = normalizeListName(input);
  if (!name) throw new AppError("validation_failed");
  return name;
}

function linkPhrase(input: string): string {
  const phrase = normalizeLinkPhrase(input);
  if (!phrase) throw new AppError("validation_failed");
  return phrase;
}

/** Adds an entry at the end of the list. The first one is the default. */
export async function createRankedEntry(
  database: Database,
  actor: Actor | null,
  input: { list: Ranked; name: string },
): Promise<{ id: string }> {
  return withTransaction(database, async (tx) => {
    const user = await authorize(tx, actor);
    const name = listName(input.name);
    const table = rankedTable(input.list);
    // One writer at a time per organization's list, so the rank and the limit are exact.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`list:${input.list}:${user.organizationId}`}))`);
    const [{ total, last }] = await tx
      .select({ total: count(), last: sql<number>`coalesce(max(${table.rank}), 0)` })
      .from(table)
      .where(eq(table.organizationId, user.organizationId));
    if (total >= RANKED[input.list].max) throw new AppError("validation_failed");
    await assertRankedNameFree(tx, user, input.list, name);
    const [created] = await tx
      .insert(table)
      .values({
        organizationId: user.organizationId,
        name,
        rank: Number(last) + 1,
        isDefault: total === 0,
      } as never)
      .onConflictDoNothing()
      .returning({ id: table.id });
    if (!created) throw new AppError("conflict");
    await audit(tx, user, actor, "lists.created", input.list, created.id);
    return { id: created.id };
  });
}

export async function renameRankedEntry(
  database: Database,
  actor: Actor | null,
  input: { list: Ranked; id: string; name: string; expectedVersion: number },
): Promise<void> {
  await withTransaction(database, async (tx) => {
    const user = await authorize(tx, actor);
    const name = listName(input.name);
    const entry = await loadEntry(tx, user, input.list, input.id);
    await assertRankedNameFree(tx, user, input.list, name, entry.id);
    await updateVersioned(tx, rankedTable(input.list), { id: entry.id, expectedVersion: input.expectedVersion }, {
      name,
    } as never);
    await audit(tx, user, actor, "lists.changed", input.list, entry.id);
  });
}

/** Swaps an entry with its neighbour, in one transaction (the ranks are unique). */
export async function moveRankedEntry(
  database: Database,
  actor: Actor | null,
  input: { list: Ranked; id: string; direction: "up" | "down"; expectedVersion: number },
): Promise<void> {
  await withTransaction(database, async (tx) => {
    const user = await authorize(tx, actor);
    const table = rankedTable(input.list);
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`list:${input.list}:${user.organizationId}`}))`);
    const entry = await loadEntry(tx, user, input.list, input.id);
    const rows = await tx
      .select({ id: table.id, rank: table.rank })
      .from(table)
      .where(eq(table.organizationId, user.organizationId));
    const otherRank = neighbourRank(
      rows.map((row) => row.rank),
      entry.rank,
      input.direction,
    );
    const other = rows.find((row) => row.rank === otherRank);
    if (!other) return;
    await updateVersioned(tx, table, { id: entry.id, expectedVersion: input.expectedVersion }, {
      rank: TEMPORARY_RANK,
    } as never);
    await tx.update(table).set({ rank: entry.rank } as never).where(eq(table.id, other.id));
    await tx.update(table).set({ rank: other.rank } as never).where(eq(table.id, entry.id));
    await audit(tx, user, actor, "lists.reordered", input.list, entry.id);
  });
}

/** Makes an active entry the default: the priority new items get, or the resolution for Done. */
export async function setDefaultRankedEntry(
  database: Database,
  actor: Actor | null,
  input: { list: Ranked; id: string; expectedVersion: number },
): Promise<void> {
  await withTransaction(database, async (tx) => {
    const user = await authorize(tx, actor);
    const table = rankedTable(input.list);
    const entry = await loadEntry(tx, user, input.list, input.id);
    if (entry.archivedAt) throw new AppError("validation_failed");
    if (entry.isDefault) return;
    await tx
      .update(table)
      .set({ isDefault: false } as never)
      .where(and(eq(table.organizationId, user.organizationId), eq(table.isDefault, true)));
    await updateVersioned(tx, table, { id: entry.id, expectedVersion: input.expectedVersion }, {
      isDefault: true,
    } as never);
    await audit(tx, user, actor, "lists.default-changed", input.list, entry.id);
  });
}

/** Archives or restores an entry. The default can't be archived, and one active entry must stay. */
export async function archiveRankedEntry(
  database: Database,
  actor: Actor | null,
  input: { list: Ranked; id: string; archived: boolean; expectedVersion: number },
): Promise<void> {
  await withTransaction(database, async (tx) => {
    const user = await authorize(tx, actor);
    const table = rankedTable(input.list);
    const entry = await loadEntry(tx, user, input.list, input.id);
    if (input.archived) {
      if (entry.isDefault) throw new AppError("validation_failed");
      if (entry.archivedAt) return;
    } else if (!entry.archivedAt) {
      return;
    }
    await updateVersioned(tx, table, { id: entry.id, expectedVersion: input.expectedVersion }, {
      archivedAt: input.archived ? sql`now()` : null,
    } as never);
    await audit(tx, user, actor, input.archived ? "lists.archived" : "lists.restored", input.list, entry.id);
  });
}

// Link types.

type LinkTypeInput = { name: string; outward: string; inward: string };

async function assertLinkNameFree(tx: Transaction, user: AuthorizedUser, name: string, exceptId?: string) {
  const [taken] = await tx
    .select({ id: linkTypes.id })
    .from(linkTypes)
    .where(
      and(
        eq(linkTypes.organizationId, user.organizationId),
        sql`lower(${linkTypes.name}) = lower(${name})`,
        exceptId ? ne(linkTypes.id, exceptId) : undefined,
      ),
    );
  if (taken) throw new AppError("conflict");
}

/** A new link type. A symmetric one reads the same both ways, so it has one phrase. */
export async function createLinkType(
  database: Database,
  actor: Actor | null,
  input: LinkTypeInput & { symmetric: boolean },
): Promise<{ id: string }> {
  return withTransaction(database, async (tx) => {
    const user = await authorize(tx, actor);
    const phrases = { name: linkPhrase(input.name), outward: linkPhrase(input.outward) };
    const opposite = input.symmetric ? phrases.outward : linkPhrase(input.inward);
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`list:link-type:${user.organizationId}`}))`);
    const [{ total }] = await tx
      .select({ total: count() })
      .from(linkTypes)
      .where(eq(linkTypes.organizationId, user.organizationId));
    if (total >= MAX_LINK_TYPES) throw new AppError("validation_failed");
    await assertLinkNameFree(tx, user, phrases.name);
    const [created] = await tx
      .insert(linkTypes)
      .values({
        organizationId: user.organizationId,
        name: phrases.name,
        outward: phrases.outward,
        inward: opposite,
        symmetric: input.symmetric,
      })
      .onConflictDoNothing()
      .returning({ id: linkTypes.id });
    if (!created) throw new AppError("conflict");
    await audit(tx, user, actor, "lists.created", "link-type", created.id);
    return { id: created.id };
  });
}

/** Renames a link type and its phrases. Whether it is symmetric never changes. */
export async function changeLinkType(
  database: Database,
  actor: Actor | null,
  input: LinkTypeInput & { id: string; expectedVersion: number },
): Promise<void> {
  await withTransaction(database, async (tx) => {
    const user = await authorize(tx, actor);
    const phrases = { name: linkPhrase(input.name), outward: linkPhrase(input.outward) };
    const [type] = await tx
      .select({ id: linkTypes.id, symmetric: linkTypes.symmetric })
      .from(linkTypes)
      .where(and(eq(linkTypes.id, input.id), eq(linkTypes.organizationId, user.organizationId)))
      .for("update");
    if (!type) throw new AppError("not_found");
    const inward = type.symmetric ? phrases.outward : linkPhrase(input.inward);
    await assertLinkNameFree(tx, user, phrases.name, type.id);
    await updateVersioned(tx, linkTypes, { id: type.id, expectedVersion: input.expectedVersion }, {
      name: phrases.name,
      outward: phrases.outward,
      inward,
    });
    await audit(tx, user, actor, "lists.changed", "link-type", type.id);
  });
}

/** Archives or restores a link type. The four built-in ones can't be archived (Phase 20 D5). */
export async function archiveLinkType(
  database: Database,
  actor: Actor | null,
  input: { id: string; archived: boolean; expectedVersion: number },
): Promise<void> {
  await withTransaction(database, async (tx) => {
    const user = await authorize(tx, actor);
    const [type] = await tx
      .select({ id: linkTypes.id, builtIn: linkTypes.builtIn, archivedAt: linkTypes.archivedAt })
      .from(linkTypes)
      .where(and(eq(linkTypes.id, input.id), eq(linkTypes.organizationId, user.organizationId)))
      .for("update");
    if (!type) throw new AppError("not_found");
    if (input.archived && type.builtIn) throw new AppError("validation_failed");
    if (input.archived === Boolean(type.archivedAt)) return;
    await updateVersioned(tx, linkTypes, { id: type.id, expectedVersion: input.expectedVersion }, {
      archivedAt: input.archived ? sql`now()` : null,
    });
    await audit(tx, user, actor, input.archived ? "lists.archived" : "lists.restored", "link-type", type.id);
  });
}

