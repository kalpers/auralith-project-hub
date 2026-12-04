import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Readable } from "node:stream";

import { CreateBucketCommand, S3Client } from "@aws-sdk/client-s3";
import { and, eq, sql } from "drizzle-orm";

import { getTestS3Endpoint } from "../../src/config/runtime";
import { getDatabase } from "../../src/db";
import { itemAttachments, outboxEvents, storedObjects } from "../../src/db/schema";
import { DiskStorage } from "../../src/infrastructure/files/disk-storage";
import type { FileStorageService } from "../../src/infrastructure/files/file-storage";
import { S3Storage } from "../../src/infrastructure/files/s3-storage";
import type { Scanner } from "../../src/infrastructure/scanning/clamav";
import { uploadAttachment, type UploadTarget } from "../../src/modules/files/attachments";
import type { Actor } from "../../src/modules/permissions/authorize";

// Ported from the Knowledge Hub's file test helpers (Phase 11).

export function makeDirectory(): string {
  return mkdtempSync(path.join(tmpdir(), "auralith-projects-files-"));
}

export const testDisk = () => new DiskStorage(makeDirectory());

/** The gateway in docker-compose.yml, with its test-only keys. Fails when it isn't running. */
export async function testS3(): Promise<S3Storage> {
  const settings = {
    region: "us-east-1",
    endpoint: getTestS3Endpoint(),
    credentials: { accessKeyId: "auralith", secretAccessKey: "local_test_only" },
  };
  const bucket = "auralith-projects-test";
  const client = new S3Client({ ...settings, forcePathStyle: true });
  await client.send(new CreateBucketCommand({ Bucket: bucket })).catch((error: Error) => {
    if (!/BucketAlready/.test(error.name)) throw error;
  });
  client.destroy();
  return new S3Storage({ type: "s3", bucket, ...settings });
}

export async function* parts(...values: (Uint8Array | string)[]): AsyncGenerator<Uint8Array> {
  for (const value of values) yield typeof value === "string" ? Buffer.from(value) : value;
}

export async function readAll(stream: Readable): Promise<Buffer> {
  const found: Buffer[] = [];
  for await (const chunk of stream) found.push(chunk as Buffer);
  return Buffer.concat(found);
}

/** Uploads through the command, to an item or (with `projectId`) to a create form. */
export async function upload(
  storage: FileStorageService,
  actor: Actor | null,
  target: UploadTarget,
  value: Uint8Array | string,
  options: { name?: string; unnamed?: boolean; declaredSize?: number; scanner?: Scanner; body?: AsyncIterable<Uint8Array> } = {},
) {
  const { scanner, body, ...rest } = options;
  return uploadAttachment(getDatabase(), { storage, scanner }, actor, {
    target,
    name: "file.txt",
    unnamed: false,
    body: body ?? parts(value),
    ...rest,
  });
}

/** Pending removals of stored bytes, for checking what was let go of. */
export async function releasedKeys(): Promise<string[]> {
  const rows = await getDatabase()
    .select({ payload: outboxEvents.payload })
    .from(outboxEvents)
    .where(and(eq(outboxEvents.event, "files.object-released"), eq(outboxEvents.status, "pending")));
  return rows.map((row) => String((row.payload as { key: string }).key));
}

/**
 * An attachment made directly, with no bytes behind it, for permission checks that never read
 * them. `itemId` null makes a pending one.
 */
export async function attachmentRow(
  user: { id: string; organizationId: string },
  itemId: string | null,
  name = "notes.txt",
): Promise<string> {
  const [object] = await getDatabase()
    .insert(storedObjects)
    .values({
      organizationId: user.organizationId,
      uploadedByUserId: user.id,
      size: 5,
      kind: "text/plain",
      checksum: "0".repeat(64),
    })
    .returning({ id: storedObjects.id });
  const [attachment] = await getDatabase()
    .insert(itemAttachments)
    .values({ organizationId: user.organizationId, itemId, storedObjectId: object.id, name, uploadedByUserId: user.id })
    .returning({ id: itemAttachments.id });
  return attachment.id;
}

/** Makes uploads look older than they are, for the cleanup. */
export const hoursAgo = (hours: number) => sql`clock_timestamp() - make_interval(hours => ${hours})`;
