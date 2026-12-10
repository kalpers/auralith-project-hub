import { createHash } from "node:crypto";
import type { Readable } from "node:stream";

import { and, eq, isNotNull, notExists } from "drizzle-orm";

import type { Database } from "@/db";
import { itemAttachments, storedObjects, users } from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import type { FileStorageService } from "@/infrastructure/files/file-storage";
import { logger } from "@/infrastructure/logging/logger";
import { writeOutboxEvent } from "@/infrastructure/outbox/write-outbox-event";
import type { Scanner } from "@/infrastructure/scanning/clamav";
import { withTransaction, type Transaction } from "@/infrastructure/transactions/with-transaction";

import { detectKind, detectSize, HEAD_BYTES } from "./detect-kind";
import { fileEventDefinitions } from "./file-events";

/** How long released bytes stay in storage, for backups (Phase 20 D26). */
export const RELEASE_DELAY_SECONDS = 24 * 60 * 60;

// Storing a file's bytes, outside any transaction (Phase 11 D8), ported from the Knowledge Hub.
// Callers authorize first and attach the object in their own transaction afterwards.

export type StoreServices = { storage: FileStorageService; scanner: Scanner | undefined };

/** Passes a body on while counting it, so it is never held in memory (D6, D7). */
class Inspection {
  size = 0;
  failure: unknown;
  private readonly hash = createHash("sha256");
  private readonly parts: Uint8Array[] = [];
  private kept = 0;

  constructor(private readonly limit: number) {}

  async *pass(body: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
    try {
      for await (const chunk of body) {
        this.size += chunk.length;
        if (this.size > this.limit) throw new AppError("too_large");
        this.hash.update(chunk);
        if (this.kept < HEAD_BYTES) {
          const part = chunk.slice(0, HEAD_BYTES - this.kept);
          this.parts.push(part);
          this.kept += part.length;
        }
        yield chunk;
      }
    } catch (error) {
      // Kept here, because storage may report it as its own.
      this.failure = error;
      throw error;
    }
  }

  get head(): Uint8Array {
    return Buffer.concat(this.parts);
  }

  get checksum(): string {
    return this.hash.digest("hex");
  }
}

export type StoredBytes = {
  size: number;
  kind: string;
  checksum: string;
  width: number | null;
  height: number | null;
  scan: "none" | "clean";
};

async function storeBytes(
  { storage, scanner }: StoreServices,
  key: string,
  limit: number,
  body: AsyncIterable<Uint8Array>,
): Promise<StoredBytes> {
  const inspection = new Inspection(limit);
  try {
    await storage.write(key, inspection.pass(body));
  } catch (error) {
    if (inspection.failure instanceof AppError) throw inspection.failure;
    // The person left, or their connection did.
    if (inspection.failure) throw new AppError("validation_failed");
    logger.error("Storing a file failed", { error });
    throw new AppError("storage_unavailable");
  }
  // Scanned before it is attached; a scanner that can't be reached refuses the upload (D10).
  if (scanner) {
    let clean: boolean;
    let stored: Readable | undefined;
    try {
      stored = await storage.read(key);
      clean = await scanner(stored);
    } catch (error) {
      logger.error("Scanning a file failed", { error });
      throw new AppError("scanner_unavailable");
    } finally {
      stored?.destroy();
    }
    if (!clean) throw new AppError("infected");
  }
  const { head, size } = inspection;
  const kind = await detectKind(head, head.length === size);
  const measured = detectSize(head, kind);
  return {
    size,
    kind,
    checksum: inspection.checksum,
    width: measured?.width ?? null,
    height: measured?.height ?? null,
    scan: scanner ? "clean" : "none",
  };
}

/**
 * Stores a body as a new object, which is recorded before anything is stored, so nothing left
 * behind is lost track of (D8). Refused or failed bytes are removed again.
 */
export async function storeObject(
  database: Database,
  services: StoreServices,
  user: { id: string; organizationId: string },
  limit: number,
  body: AsyncIterable<Uint8Array>,
): Promise<{ objectId: string; found: StoredBytes }> {
  const [object] = await database
    .insert(storedObjects)
    .values({ organizationId: user.organizationId, uploadedByUserId: user.id })
    .returning();
  try {
    return { objectId: object.id, found: await storeBytes(services, object.key, limit, body) };
  } catch (error) {
    await releaseObject(database, object.id);
    throw error;
  }
}

/** Records what was found in stored bytes. False if it was removed as left over meanwhile. */
export async function recordObject(tx: Transaction, objectId: string, found: StoredBytes): Promise<boolean> {
  const [object] = await tx.update(storedObjects).set(found).where(eq(storedObjects.id, objectId)).returning();
  return Boolean(object);
}

/**
 * Lets go of stored objects no attachment uses any more (D14). Their bytes are removed through the
 * outbox after commit. Returns how many were let go of.
 */
export async function releaseObjects(tx: Transaction, objectIds: string[]): Promise<number> {
  let released = 0;
  for (const id of [...new Set(objectIds)].sort()) {
    // Waits for anyone about to use it. The next statement sees whether they did.
    const [object] = await tx.select().from(storedObjects).where(eq(storedObjects.id, id)).for("update");
    if (!object) continue;
    const removed = await tx
      .delete(storedObjects)
      .where(
        and(
          eq(storedObjects.id, id),
          notExists(
            tx
              .select({ id: itemAttachments.id })
              .from(itemAttachments)
              .where(and(eq(itemAttachments.storedObjectId, id), isNotNull(itemAttachments.storedObjectId))),
          ),
          // A profile photo is held by its person (Phase 17 D14).
          notExists(tx.select({ id: users.id }).from(users).where(eq(users.photoObjectId, id))),
        ),
      )
      .returning({ id: storedObjects.id });
    if (removed.length === 0) continue;
    released += 1;
    await writeOutboxEvent(tx, fileEventDefinitions, {
      organizationId: object.organizationId,
      event: "files.object-released",
      payload: { key: object.key },
      // Bytes stay a day after the last use ends, so a backup taken meanwhile still finds every
      // object its database snapshot refers to (Phase 20 D26).
      delaySeconds: RELEASE_DELAY_SECONDS,
    });
  }
  return released;
}

export async function releaseObject(database: Database, objectId: string): Promise<void> {
  try {
    await withTransaction(database, (tx) => releaseObjects(tx, [objectId]));
  } catch (error) {
    // The hourly cleanup will find it.
    logger.error("Removing a refused file failed", { error });
  }
}
