import { Readable } from "node:stream";

import { DeleteObjectCommand, GetObjectCommand, NoSuchKey, S3Client } from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";

import type { FileStorageSettings } from "@/config/runtime";

import { checkKey, MissingObjectError, type ByteRange, type FileStorageService } from "./file-storage";

type Settings = Extract<FileStorageSettings, { type: "s3" }>;

/** A private bucket (Phase 11 D4). Nothing is ever linked to directly; downloads pass the app (D21). */
export class S3Storage implements FileStorageService {
  private readonly client: S3Client;
  private readonly bucket: string;

  constructor({ bucket, region, endpoint, credentials }: Settings) {
    this.bucket = bucket;
    this.client = new S3Client({
      region,
      credentials,
      ...(endpoint && { endpoint, forcePathStyle: true }),
      requestHandler: { connectionTimeout: 5_000, socketTimeout: 60_000 },
    });
  }

  /** Nothing appears under the key until all parts have arrived. */
  async write(key: string, body: AsyncIterable<Uint8Array>): Promise<void> {
    checkKey(key);
    const upload = new Upload({
      client: this.client,
      // One part in memory at a time, and one being sent.
      queueSize: 2,
      partSize: 8 * 1024 * 1024,
      params: {
        Bucket: this.bucket,
        Key: key,
        Body: Readable.from(body, { objectMode: false }),
        ContentType: "application/octet-stream",
      },
    });
    try {
      await upload.done();
    } catch (error) {
      // Parts already sent would otherwise stay.
      await upload.abort().catch(() => {});
      throw error;
    }
  }

  async read(key: string, range?: ByteRange): Promise<Readable> {
    checkKey(key);
    try {
      const { Body } = await this.client.send(
        new GetObjectCommand({
          Bucket: this.bucket,
          Key: key,
          Range: range && `bytes=${range.start}-${range.end}`,
        }),
      );
      return Body as Readable;
    } catch (error) {
      throw error instanceof NoSuchKey ? new MissingObjectError() : error;
    }
  }

  async remove(key: string): Promise<void> {
    checkKey(key);
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }
}
