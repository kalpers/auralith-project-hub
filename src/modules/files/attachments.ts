import { and, asc, count, eq, inArray, isNotNull, isNull, lt, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import type { Database } from "@/db";
import { itemAttachments, organizations, storedObjects, users, workItems } from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import { withTransaction, type Transaction } from "@/infrastructure/transactions/with-transaction";
import { writeAuditEvent } from "@/modules/auditing/write-audit-event";
import { announceItemChange } from "@/modules/live-updates/live-events";
import { requireUser, type Actor, type AuthorizedUser } from "@/modules/permissions/authorize";
import {
  getItemPermissions,
  holdsOnItem,
  requireItemPermission,
  type AuthorizedItem,
  type ItemRow,
} from "@/modules/permissions/item-access";
import { requireProjectPermission } from "@/modules/permissions/project-access";
import type { ProjectPermission } from "@/modules/permissions/project-permissions";
import { writeHistory } from "@/modules/work-items/history";

import {
  generatedName,
  MAX_ATTACHMENTS_PER_ITEM,
  MAX_UPLOADS_AT_ONCE,
  MEGABYTE,
  PENDING_HOURS,
} from "./file-rules";
import {
  recordObject,
  releaseObject,
  releaseObjects,
  storeObject,
  type StoreServices,
  type StoredBytes,
} from "./stored-objects";

// Attachments on work items (area 10, Phase 11 D12 to D18). Rights come only from the item, through
// the permissions module. A pending attachment (no item yet) is seen only by its uploader.

export type ShownAttachment = {
  id: string;
  name: string;
  size: number;
  kind: string;
  width: number | null;
  height: number | null;
  uploadedBy: { id: string; name: string };
  createdAt: Date;
};

const uploader = alias(users, "uploader");

const shownColumns = {
  id: itemAttachments.id,
  name: itemAttachments.name,
  size: storedObjects.size,
  kind: storedObjects.kind,
  width: storedObjects.width,
  height: storedObjects.height,
  uploaderId: itemAttachments.uploadedByUserId,
  uploaderName: uploader.name,
  createdAt: itemAttachments.createdAt,
};

type ShownRow = {
  id: string;
  name: string;
  size: number | null;
  kind: string | null;
  width: number | null;
  height: number | null;
  uploaderId: string;
  uploaderName: string;
  createdAt: Date;
};

const show = (row: ShownRow): ShownAttachment => ({
  id: row.id,
  name: row.name,
  size: row.size ?? 0,
  kind: row.kind ?? "application/octet-stream",
  width: row.width,
  height: row.height,
  uploadedBy: { id: row.uploaderId, name: row.uploaderName },
  createdAt: row.createdAt,
});

/** An item's attachments, oldest first. Called by item reads after they checked the reader may view it. */
export async function listItemAttachments(tx: Transaction, itemId: string): Promise<ShownAttachment[]> {
  const rows = await tx
    .select(shownColumns)
    .from(itemAttachments)
    .innerJoin(storedObjects, eq(storedObjects.id, itemAttachments.storedObjectId))
    .innerJoin(uploader, eq(uploader.id, itemAttachments.uploadedByUserId))
    .where(and(eq(itemAttachments.itemId, itemId), isNull(itemAttachments.removedAt)))
    .orderBy(asc(itemAttachments.createdAt), asc(itemAttachments.id));
  return rows.map(show);
}

/** Whether a person may remove an attachment (D12): their own with "attach", any with "delete items". */
export function mayRemoveAttachment(
  permissions: ReadonlySet<ProjectPermission>,
  userId: string,
  uploadedByUserId: string,
): boolean {
  return permissions.has("items.delete") || (uploadedByUserId === userId && permissions.has("items.attach"));
}

/** The largest upload, as organization admins set it (D7). */
export async function maxUploadMegabytes(tx: Transaction, organizationId: string): Promise<number> {
  const [row] = await tx
    .select({ megabytes: organizations.maxUploadMegabytes })
    .from(organizations)
    .where(eq(organizations.id, organizationId));
  return row.megabytes;
}

async function uploadLimit(tx: Transaction, organizationId: string): Promise<number> {
  return (await maxUploadMegabytes(tx, organizationId)) * MEGABYTE;
}

/** At most 200 attachments on an item, removed ones not counted (D11). */
async function assertRoom(tx: Transaction, itemId: string, adding = 1): Promise<void> {
  const [{ total }] = await tx
    .select({ total: count() })
    .from(itemAttachments)
    .where(and(eq(itemAttachments.itemId, itemId), isNull(itemAttachments.removedAt)));
  if (total + adding > MAX_ATTACHMENTS_PER_ITEM) throw new AppError("too_many_files");
}

/** History, the version and the live event for attachments added to or removed from an item (D15, D24). */
async function recordChange(
  tx: Transaction,
  item: ItemRow,
  userId: string,
  changes: { added?: string[]; removed?: string[] },
): Promise<void> {
  const entries = [
    ...(changes.added ?? []).map((id) => ({ field: "attachment" as const, from: null, to: id })),
    ...(changes.removed ?? []).map((id) => ({ field: "attachment" as const, from: id, to: null })),
  ];
  if (entries.length === 0) return;
  await writeHistory(tx, item, userId, entries);
  await tx
    .update(workItems)
    .set({ version: sql`${workItems.version} + 1`, updatedAt: sql`now()` })
    .where(eq(workItems.id, item.id));
  await announceItemChange(tx, {
    projectId: item.projectId,
    itemId: item.id,
    parentId: item.parentId,
    change: "updated",
  });
}

export type UploadTarget = { itemId: string } | { projectId: string };

export type UploadInput = {
  target: UploadTarget;
  name: string;
  /** A pasted image has no name of its own (D13). */
  unnamed: boolean;
  declaredSize?: number;
  body: AsyncIterable<Uint8Array>;
};

/**
 * Who may upload where (D6, D12, D18): "attach files" on the item, or for the create form "create
 * items" and "attach files" on the project.
 */
async function authorizeUpload(
  tx: Transaction,
  actor: Actor | null,
  target: UploadTarget,
  lock: boolean,
): Promise<{ user: AuthorizedUser; item?: AuthorizedItem; projectId: string }> {
  if ("itemId" in target) {
    const item = await requireItemPermission(tx, actor, { id: target.itemId }, "items.attach", { lock });
    return { user: item.user, item, projectId: item.project.id };
  }
  const { user, project, permissions } = await requireProjectPermission(
    tx,
    actor,
    { id: target.projectId },
    "items.create",
  );
  if (!permissions.has("items.attach")) throw new AppError("forbidden");
  return { user, projectId: project.id };
}

// Exactly one web process runs, so counting here is enough. On globalThis for dev-server reloads.
const store = globalThis as typeof globalThis & { auralithProjectsUploads?: Map<string, number> };
const running = (store.auralithProjectsUploads ??= new Map<string, number>());

/**
 * Stores one file and attaches it to an item, or keeps it pending for the create form (D6 to D8,
 * D18). Authorized before reading the body, and again when attaching, because storing can take long.
 */
export async function uploadAttachment(
  database: Database,
  services: StoreServices,
  actor: Actor | null,
  input: UploadInput,
): Promise<ShownAttachment> {
  const { user, limit, projectId } = await withTransaction(database, async (tx) => {
    const authorized = await authorizeUpload(tx, actor, input.target, false);
    if (authorized.item) await assertRoom(tx, authorized.item.item.id);
    return { ...authorized, limit: await uploadLimit(tx, authorized.user.organizationId) };
  });
  if ((input.declaredSize ?? 0) > limit) throw new AppError("too_large");

  const others = running.get(user.id) ?? 0;
  if (others >= MAX_UPLOADS_AT_ONCE) throw new AppError("too_many");
  running.set(user.id, others + 1);
  try {
    let stored: { objectId: string; found: StoredBytes };
    try {
      stored = await storeObject(database, services, user, limit, input.body);
    } catch (error) {
      if (error instanceof AppError && error.code === "infected") {
        await auditInfected(database, actor!, user, input.target, projectId);
      }
      throw error;
    }
    try {
      return await attachStored(database, actor, input, stored.objectId, stored.found);
    } catch (error) {
      await releaseObject(database, stored.objectId);
      throw error;
    }
  } finally {
    const left = (running.get(user.id) ?? 1) - 1;
    if (left > 0) running.set(user.id, left);
    else running.delete(user.id);
  }
}

async function attachStored(
  database: Database,
  actor: Actor | null,
  input: UploadInput,
  objectId: string,
  found: StoredBytes,
): Promise<ShownAttachment> {
  return withTransaction(database, async (tx) => {
    const { user, item } = await authorizeUpload(tx, actor, input.target, true);
    // Removed as left over meanwhile.
    if (!(await recordObject(tx, objectId, found))) throw new AppError("storage_unavailable");
    if (item) await assertRoom(tx, item.item.id);
    const name = input.unnamed ? generatedName(found.kind) : input.name;
    const [attachment] = await tx
      .insert(itemAttachments)
      .values({
        organizationId: user.organizationId,
        itemId: item?.item.id ?? null,
        storedObjectId: objectId,
        name,
        uploadedByUserId: user.id,
      })
      .returning();
    if (item) await recordChange(tx, item.item, user.id, { added: [attachment.id] });
    return show({
      ...attachment,
      ...found,
      uploaderId: user.id,
      uploaderName: user.name,
    });
  });
}

/** Recorded even if they have lost access meanwhile. IDs only (D25). */
async function auditInfected(
  database: Database,
  actor: Actor,
  user: AuthorizedUser,
  target: UploadTarget,
  projectId: string,
): Promise<void> {
  await withTransaction(database, async (tx) => {
    const itemId = "itemId" in target ? target.itemId : null;
    await writeAuditEvent(tx, {
      organizationId: user.organizationId,
      event: "files.infected-refused",
      actor: { type: "user", userId: user.id },
      target: itemId ? { type: "work-item", id: itemId } : { type: "project", id: projectId },
      details: { itemId, projectId },
      requestId: actor.requestId,
    });
  });
}

/**
 * Removes an attachment from its item (D12, D14): it leaves at once, history records it, and its
 * bytes go once nothing else uses them. Hidden and missing attachments are not found.
 */
export async function removeAttachment(
  database: Database,
  actor: Actor | null,
  input: { attachmentId: string },
): Promise<void> {
  await withTransaction(database, async (tx) => {
    const user = await requireUser(tx, actor);
    const [found] = await tx
      .select({ itemId: itemAttachments.itemId })
      .from(itemAttachments)
      .where(
        and(
          eq(itemAttachments.id, input.attachmentId),
          eq(itemAttachments.organizationId, user.organizationId),
          isNotNull(itemAttachments.itemId),
          isNull(itemAttachments.removedAt),
        ),
      );
    if (!found?.itemId) throw new AppError("not_found");
    const { item, permissions } = await requireItemPermission(tx, actor, { id: found.itemId }, "project.browse", {
      lock: true,
    });
    const [attachment] = await tx
      .select()
      .from(itemAttachments)
      .where(and(eq(itemAttachments.id, input.attachmentId), isNull(itemAttachments.removedAt)))
      .for("update");
    if (!attachment || attachment.itemId !== item.id) throw new AppError("not_found");
    if (!mayRemoveAttachment(permissions, user.id, attachment.uploadedByUserId)) {
      throw new AppError("forbidden");
    }
    await tx
      .update(itemAttachments)
      .set({ removedAt: sql`now()`, removedByUserId: user.id, storedObjectId: null })
      .where(eq(itemAttachments.id, attachment.id));
    await releaseObjects(tx, [attachment.storedObjectId!]);
    await recordChange(tx, item, user.id, { removed: [attachment.id] });
  });
}

/** Drops a create-form upload its uploader no longer wants (D18). Anyone else's is not found. */
export async function discardPendingAttachment(
  database: Database,
  actor: Actor | null,
  input: { attachmentId: string },
): Promise<void> {
  await withTransaction(database, async (tx) => {
    const user = await requireUser(tx, actor);
    const [removed] = await tx
      .delete(itemAttachments)
      .where(
        and(
          eq(itemAttachments.id, input.attachmentId),
          eq(itemAttachments.uploadedByUserId, user.id),
          isNull(itemAttachments.itemId),
        ),
      )
      .returning();
    if (!removed) throw new AppError("not_found");
    await releaseObjects(tx, [removed.storedObjectId!]);
  });
}

/**
 * Attaches the creator's pending uploads to their new item (D18), in its creating transaction.
 * Anything not theirs, or no longer pending, is refused.
 */
export async function attachPendingUploads(
  tx: Transaction,
  item: ItemRow,
  userId: string,
  attachmentIds: readonly string[],
): Promise<void> {
  const wanted = [...new Set(attachmentIds)];
  if (wanted.length === 0) return;
  if (wanted.length > MAX_ATTACHMENTS_PER_ITEM) throw new AppError("too_many_files");
  // Images in the new item's text have already brought theirs along (`settleImages`).
  const here = await tx
    .select({ id: itemAttachments.id })
    .from(itemAttachments)
    .where(and(inArray(itemAttachments.id, wanted), eq(itemAttachments.itemId, item.id)));
  const done = new Set(here.map((row) => row.id));
  const ids = wanted.filter((id) => !done.has(id));
  if (ids.length === 0) return;
  const attached = await tx
    .update(itemAttachments)
    .set({ itemId: item.id })
    .where(
      and(
        inArray(itemAttachments.id, ids),
        eq(itemAttachments.uploadedByUserId, userId),
        isNull(itemAttachments.itemId),
      ),
    )
    .returning({ id: itemAttachments.id });
  if (attached.length !== ids.length) throw new AppError("validation_failed");
  await assertRoom(tx, item.id, 0);
  await writeHistory(
    tx,
    item,
    userId,
    attached.map(({ id }) => ({ field: "attachment" as const, from: null, to: id })),
  );
}

/**
 * Images in rich text may show only their own item's attachments (D17). For each image whose
 * attachment is elsewhere: one on another item the person can view is copied here (sharing the
 * stored bytes) when they may attach files; their own pending upload is attached here; anything else
 * is left out. Returns the document to store and how many images were left out.
 */
export async function settleImages<T extends { content: unknown[] } | null>(
  tx: Transaction,
  target: { item: ItemRow; userId: string; permissions: ReadonlySet<ProjectPermission> },
  doc: T,
): Promise<{ doc: T; leftOut: number }> {
  if (!doc) return { doc, leftOut: 0 };
  const ids = [...new Set(imageIdsIn(doc))];
  if (ids.length === 0) return { doc, leftOut: 0 };
  const rows = await tx
    .select({
      id: itemAttachments.id,
      itemId: itemAttachments.itemId,
      storedObjectId: itemAttachments.storedObjectId,
      name: itemAttachments.name,
      uploadedByUserId: itemAttachments.uploadedByUserId,
      organizationId: itemAttachments.organizationId,
      viewable: sql<boolean>`${itemAttachments.itemId} is not null and ${holdsOnItem(
        sql`${target.userId}::uuid`,
        sql`${itemAttachments.itemId}`,
        "project.browse",
      )}`,
    })
    .from(itemAttachments)
    .where(and(inArray(itemAttachments.id, ids), eq(itemAttachments.organizationId, target.item.organizationId)));
  const byId = new Map(rows.map((row) => [row.id, row]));
  const mayAttach = target.permissions.has("items.attach");
  const replace = new Map<string, string | null>();
  const copied: string[] = [];
  const adopted: string[] = [];
  for (const id of ids) {
    const row = byId.get(id);
    if (row?.itemId === target.item.id) continue;
    if (row && row.itemId === null && row.uploadedByUserId === target.userId && mayAttach) {
      adopted.push(id);
      continue;
    }
    if (row && row.itemId !== null && row.storedObjectId && row.viewable && mayAttach) {
      const [copy] = await tx
        .insert(itemAttachments)
        .values({
          organizationId: row.organizationId,
          itemId: target.item.id,
          storedObjectId: row.storedObjectId,
          name: row.name,
          uploadedByUserId: target.userId,
        })
        .returning({ id: itemAttachments.id });
      copied.push(copy.id);
      replace.set(id, copy.id);
      continue;
    }
    replace.set(id, null);
  }
  if (adopted.length > 0) {
    await tx
      .update(itemAttachments)
      .set({ itemId: target.item.id })
      .where(and(inArray(itemAttachments.id, adopted), isNull(itemAttachments.itemId)));
  }
  const added = [...adopted, ...copied];
  if (added.length > 0) {
    await assertRoom(tx, target.item.id, 0);
    await writeHistory(
      tx,
      target.item,
      target.userId,
      added.map((id) => ({ field: "attachment" as const, from: null, to: id })),
    );
  }
  const leftOut = [...replace.values()].filter((value) => value === null).length;
  return { doc: replace.size > 0 ? (rewriteImages(doc, replace) as T) : doc, leftOut };
}

/** Like `settleImages`, for an item just created or locked by the caller. */
export async function settleItemImages<T extends { content: unknown[] } | null>(
  tx: Transaction,
  item: ItemRow,
  userId: string,
  doc: T,
): Promise<{ doc: T; leftOut: number }> {
  const permissions = await getItemPermissions(tx, userId, item.id);
  return settleImages(tx, { item, userId, permissions }, doc);
}

type Node = { type?: unknown; attrs?: Record<string, unknown>; content?: unknown };

/** The attachments a document's images show. */
export function imageIdsIn(doc: { content: unknown[] } | null): string[] {
  const ids: string[] = [];
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) value.forEach(visit);
    else if (value && typeof value === "object") {
      const node = value as Node;
      if (node.type === "image" && typeof node.attrs?.attachmentId === "string") ids.push(node.attrs.attachmentId);
      visit(node.content);
    }
  };
  visit(doc?.content);
  return ids;
}

/** Points images at other attachments, or leaves them out (null). Nothing else changes. */
function rewriteImages(doc: { content: unknown[] }, replace: Map<string, string | null>): unknown {
  const visit = (value: unknown): unknown => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return value;
    const node = value as Node;
    if (!Array.isArray(node.content)) return node;
    const content = node.content.flatMap((child: unknown) => {
      const childNode = child as Node;
      if (childNode?.type === "image") {
        const id = String(childNode.attrs?.attachmentId);
        if (!replace.has(id)) return [child];
        const to = replace.get(id);
        return to ? [{ ...childNode, attrs: { ...childNode.attrs, attachmentId: to } }] : [];
      }
      return [visit(child)];
    });
    return { ...node, content };
  };
  return visit(doc);
}

export type OpenedAttachment = {
  name: string;
  kind: string;
  size: number;
  key: string;
  objectId: string;
};

/**
 * An attachment to download (D21): on an item the reader can view, or their own pending upload.
 * Missing, hidden, removed and someone else's pending uploads are all not found.
 */
export async function openAttachment(
  database: Database,
  actor: Actor | null,
  attachmentId: string,
): Promise<OpenedAttachment> {
  return withTransaction(database, async (tx) => {
    const user = await requireUser(tx, actor);
    const [row] = await tx
      .select({
        itemId: itemAttachments.itemId,
        uploadedByUserId: itemAttachments.uploadedByUserId,
        name: itemAttachments.name,
        kind: storedObjects.kind,
        size: storedObjects.size,
        key: storedObjects.key,
        objectId: storedObjects.id,
      })
      .from(itemAttachments)
      .innerJoin(storedObjects, eq(storedObjects.id, itemAttachments.storedObjectId))
      .where(
        and(
          eq(itemAttachments.id, attachmentId),
          eq(itemAttachments.organizationId, user.organizationId),
          isNull(itemAttachments.removedAt),
          isNotNull(storedObjects.kind),
        ),
      );
    if (!row) throw new AppError("not_found");
    if (row.itemId === null) {
      if (row.uploadedByUserId !== user.id) throw new AppError("not_found");
    } else {
      await requireItemPermission(tx, actor, { id: row.itemId }, "project.browse");
    }
    return { name: row.name, kind: row.kind!, size: row.size!, key: row.key, objectId: row.objectId };
  });
}

/** Names of attachments for history (D15), on an item the reader can view. Removed ones are kept. */
export async function attachmentNames(
  tx: Transaction,
  itemId: string,
  ids: readonly string[],
): Promise<Record<string, { name: string; removed: boolean }>> {
  if (ids.length === 0) return {};
  const rows = await tx
    .select({ id: itemAttachments.id, name: itemAttachments.name, removedAt: itemAttachments.removedAt })
    .from(itemAttachments)
    .where(and(inArray(itemAttachments.id, [...new Set(ids)]), eq(itemAttachments.itemId, itemId)));
  return Object.fromEntries(rows.map((row) => [row.id, { name: row.name, removed: row.removedAt !== null }]));
}

const LEFTOVER_BATCH = 100;

/**
 * For the hourly cleanup (D8, D18): create-form uploads older than a day, and stored objects no
 * attachment ever used (as after a crash).
 */
export async function removeLeftoverUploads(database: Database): Promise<number> {
  const due = sql`clock_timestamp() - make_interval(hours => ${PENDING_HOURS})`;
  const pending = await database
    .select({ id: itemAttachments.id })
    .from(itemAttachments)
    .where(and(isNull(itemAttachments.itemId), lt(itemAttachments.createdAt, due)))
    .limit(LEFTOVER_BATCH);
  let removed = 0;
  for (const { id } of pending) {
    removed += await withTransaction(database, async (tx) => {
      const [row] = await tx
        .delete(itemAttachments)
        .where(and(eq(itemAttachments.id, id), isNull(itemAttachments.itemId)))
        .returning();
      return row?.storedObjectId ? releaseObjects(tx, [row.storedObjectId]) : 0;
    });
  }
  const unused = await database
    .select({ id: storedObjects.id })
    .from(storedObjects)
    .where(
      and(
        lt(storedObjects.createdAt, due),
        sql`not exists (select 1 from ${itemAttachments} a where a.stored_object_id = ${storedObjects.id})`,
        sql`not exists (select 1 from users u where u.photo_object_id = ${storedObjects.id})`,
      ),
    )
    .limit(LEFTOVER_BATCH);
  for (const { id } of unused) {
    removed += await withTransaction(database, (tx) => releaseObjects(tx, [id]));
  }
  return removed;
}
