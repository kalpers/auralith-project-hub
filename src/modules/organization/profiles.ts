import { and, asc, eq, or, sql } from "drizzle-orm";

import type { Database } from "@/db";
import { sbuMemberships, sbus, users, workItems, projects, workflowStatuses } from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import { withTransaction, type Transaction } from "@/infrastructure/transactions/with-transaction";
import { writeAuditEvent } from "@/modules/auditing/write-audit-event";
import { releaseObject, releaseObjects, recordObject, storeObject, type StoreServices } from "@/modules/files/stored-objects";
import { storedObjects } from "@/db/schema";
import { inArray } from "drizzle-orm";
import { PROFILE_WORK_ROWS, titleInput, MAX_PHOTO_BYTES, isPhotoKind, photoPath, visibleSbus } from "@/modules/home/home-rules";
import { requirePermission, requireUser, type Actor } from "@/modules/permissions/authorize";
import { itemFilter } from "@/modules/permissions/item-access";
import { getSbuPermissions } from "@/modules/permissions/sbu-access";
import { formatItemKey } from "@/modules/work-items/item-rules";

// Profiles (15.2, Phase 17): adapted from the Knowledge Hub's. Name, title, photo, SBUs and recent
// work the viewer can see. Never an email address.

type ProfileEvent = "users.title-changed" | "users.photo-changed" | "users.title-removed" | "users.photo-removed";

async function audit(
  tx: Transaction,
  actor: Actor,
  target: { id: string; organizationId: string },
  event: ProfileEvent,
): Promise<void> {
  await writeAuditEvent(tx, {
    organizationId: target.organizationId,
    event,
    actor: { type: "user", userId: actor.userId },
    target: { type: "user", id: target.id },
    details: {},
    requestId: actor.requestId,
  });
}

async function loadPerson(tx: Transaction, organizationId: string, userId: string, lock = false) {
  const query = tx
    .select()
    .from(users)
    .where(and(eq(users.id, userId), eq(users.organizationId, organizationId)))
    .$dynamic();
  const [person] = lock ? await query.for("no key update") : await query;
  // Another organization's person and a missing one look the same.
  if (!person) throw new AppError("not_found");
  return person;
}

/** Items assigned to or reported by the person that the viewer can view, newest change first (D12). */
async function recentWork(tx: Transaction, viewerId: string, personId: string) {
  const rows = await tx
    .select({
      id: workItems.id,
      number: workItems.number,
      projectKey: projects.key,
      summary: workItems.summary,
      statusName: workflowStatuses.name,
      statusCategory: workflowStatuses.category,
      updatedAt: workItems.updatedAt,
    })
    .from(workItems)
    .innerJoin(projects, eq(projects.id, workItems.projectId))
    .innerJoin(workflowStatuses, eq(workflowStatuses.id, workItems.statusId))
    .where(
      and(
        or(eq(workItems.assigneeUserId, personId), eq(workItems.reporterUserId, personId)),
        itemFilter(viewerId, "project.browse"),
      ),
    )
    .orderBy(sql`${workItems.updatedAt} desc`, asc(workItems.id))
    .limit(PROFILE_WORK_ROWS);
  return rows.map((row) => ({
    id: row.id,
    key: formatItemKey(row.projectKey, row.number),
    summary: row.summary,
    statusName: row.statusName,
    statusCategory: row.statusCategory,
    updatedAt: row.updatedAt,
  }));
}

/**
 * A person's profile, for any signed-in person in the organization (D9). Never their email. SBUs
 * only where the viewer may see the members, or on their own profile (D11).
 */
export async function getProfile(database: Database, actor: Actor | null, userId: string) {
  return withTransaction(database, async (tx) => {
    const viewer = await requireUser(tx, actor);
    const person = await loadPerson(tx, viewer.organizationId, userId);
    if (person.status === "anonymized") {
      return { id: person.id, name: person.name, anonymized: true as const };
    }
    const memberships = await tx
      .select({ id: sbus.id, name: sbus.name })
      .from(sbuMemberships)
      .innerJoin(sbus, eq(sbus.id, sbuMemberships.sbuId))
      .where(eq(sbuMemberships.userId, person.id))
      .orderBy(asc(sql`lower(${sbus.name})`), asc(sbus.id));
    const mayView = new Set<string>();
    if (person.id !== viewer.id) {
      for (const sbu of memberships) {
        if ((await getSbuPermissions(tx, viewer, sbu.id)).has("sbu.view-members")) mayView.add(sbu.id);
      }
    }
    return {
      id: person.id,
      name: person.name,
      anonymized: false as const,
      deactivated: person.status === "deactivated",
      title: person.title,
      photo: person.photoChangedAt ? photoPath(person.id, person.photoChangedAt) : null,
      sbus: visibleSbus(memberships, { isMe: person.id === viewer.id, mayViewMembers: (id) => mayView.has(id) }),
      recentWork: await recentWork(tx, viewer.id, person.id),
      isMe: person.id === viewer.id,
      mayRemove: viewer.permissions.has("users.manage") && person.id !== viewer.id,
    };
  });
}

/** The title is cleaned and checked here, whoever calls (D13). Empty clears it. */
export async function setMyTitle(database: Database, actor: Actor | null, input: string | null): Promise<void> {
  await withTransaction(database, async (tx) => {
    const user = await requireUser(tx, actor, { lock: true });
    const parsed = titleInput.safeParse(input ?? "");
    if (!parsed.success) throw new AppError("validation_failed");
    const title = parsed.data;
    await tx
      .update(users)
      .set({ title, version: sql`${users.version} + 1` })
      .where(eq(users.id, user.id));
    await audit(tx, actor!, user, "users.title-changed");
  });
}

/** PNG, JPEG or WebP up to 2 MB, recognized by its bytes. Never SVG (D14). */
export async function setMyPhoto(
  database: Database,
  services: StoreServices,
  actor: Actor | null,
  body: AsyncIterable<Uint8Array>,
): Promise<{ path: string }> {
  const me = await withTransaction(database, (tx) => requireUser(tx, actor));
  const { objectId, found } = await storeObject(database, services, me, MAX_PHOTO_BYTES, body);
  try {
    if (!isPhotoKind(found.kind)) throw new AppError("validation_failed");
    return await withTransaction(database, async (tx) => {
      // Checked again, as storing may have taken a while.
      const user = await requireUser(tx, actor, { lock: true });
      if (!(await recordObject(tx, objectId, found))) throw new AppError("conflict");
      const [before] = await tx.select({ id: users.photoObjectId }).from(users).where(eq(users.id, user.id));
      const [after] = await tx
        .update(users)
        .set({
          photoObjectId: objectId,
          photoKind: found.kind,
          photoChangedAt: sql`clock_timestamp()`,
          version: sql`${users.version} + 1`,
        })
        .where(eq(users.id, user.id))
        .returning({ changedAt: users.photoChangedAt });
      if (before.id) await releaseObjects(tx, [before.id]);
      await audit(tx, actor!, user, "users.photo-changed");
      return { path: photoPath(user.id, after.changedAt!) };
    });
  } catch (error) {
    await releaseObject(database, objectId);
    throw error;
  }
}

async function clearPhoto(tx: Transaction, person: { id: string; photoObjectId: string | null }) {
  await tx
    .update(users)
    .set({ photoObjectId: null, photoKind: null, photoChangedAt: null, version: sql`${users.version} + 1` })
    .where(eq(users.id, person.id));
  if (person.photoObjectId) await releaseObjects(tx, [person.photoObjectId]);
}

export async function removeMyPhoto(database: Database, actor: Actor | null): Promise<void> {
  await withTransaction(database, async (tx) => {
    const user = await requireUser(tx, actor, { lock: true });
    const person = await loadPerson(tx, user.organizationId, user.id);
    if (!person.photoObjectId) return;
    await clearPhoto(tx, person);
    await audit(tx, actor!, user, "users.photo-changed");
  });
}

/** An organization admin removes something unsuitable from someone's profile (D14). */
export async function removeProfileItem(
  database: Database,
  actor: Actor | null,
  input: { userId: string; item: "title" | "photo" },
): Promise<void> {
  await withTransaction(database, async (tx) => {
    const admin = await requirePermission(tx, actor, "users.manage");
    const person = await loadPerson(tx, admin.organizationId, input.userId, true);
    if (input.item === "title") {
      if (person.title === null) return;
      await tx
        .update(users)
        .set({ title: null, version: sql`${users.version} + 1` })
        .where(eq(users.id, person.id));
      await audit(tx, actor!, person, "users.title-removed");
    } else {
      if (!person.photoObjectId) return;
      await clearPhoto(tx, person);
      await audit(tx, actor!, person, "users.photo-removed");
    }
  });
}

/** When a person is anonymized (D14). Part of that command's transaction. */
export async function forgetProfile(tx: Transaction, userId: string): Promise<void> {
  const [person] = await tx.select({ id: users.id, photoObjectId: users.photoObjectId }).from(users).where(eq(users.id, userId));
  await tx.update(users).set({ title: null }).where(eq(users.id, userId));
  if (person?.photoObjectId) await clearPhoto(tx, person);
}

/** A photo, for any signed-in person while the person isn't anonymized. A missing one is not found (C4). */
export async function openPhoto(database: Database, actor: Actor | null, userId: string) {
  return withTransaction(database, async (tx) => {
    const viewer = await requireUser(tx, actor);
    const [person] = await tx
      .select({
        key: storedObjects.key,
        kind: users.photoKind,
        changedAt: users.photoChangedAt,
        status: users.status,
        size: storedObjects.size,
      })
      .from(users)
      .innerJoin(storedObjects, eq(storedObjects.id, users.photoObjectId))
      .where(and(eq(users.id, userId), eq(users.organizationId, viewer.organizationId)));
    if (!person?.kind || !person.changedAt || person.status === "anonymized") throw new AppError("not_found");
    return { key: person.key, kind: person.kind, changedAt: person.changedAt };
  });
}

/** Photo addresses for some people, by ID, for screens that show names (D15). Those without one are left out. */
export async function photosOf(tx: Transaction, userIds: string[]): Promise<Record<string, string>> {
  const ids = [...new Set(userIds)];
  if (ids.length === 0) return {};
  const rows = await tx
    .select({ id: users.id, changedAt: users.photoChangedAt })
    .from(users)
    .where(inArray(users.id, ids));
  return Object.fromEntries(rows.flatMap((row) => (row.changedAt ? [[row.id, photoPath(row.id, row.changedAt)]] : [])));
}
