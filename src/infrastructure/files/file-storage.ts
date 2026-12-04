import type { Readable } from "node:stream";

import { getFileStorageSettings } from "@/config/runtime";

import { DiskStorage } from "./disk-storage";
import { S3Storage } from "./s3-storage";

/** Both ends are included. */
export type ByteRange = { start: number; end: number };

/**
 * Where uploaded bytes are kept (Phase 11 D1), ported from the Knowledge Hub. Keys are random IDs
 * (D2). Names, rights and everything else are in the database.
 */
export interface FileStorageService {
  /** Stores all of the body or nothing. */
  write(key: string, body: AsyncIterable<Uint8Array>): Promise<void>;
  /** Throws MissingObjectError when there is nothing under the key. */
  read(key: string, range?: ByteRange): Promise<Readable>;
  /** Removing what isn't there is not an error. */
  remove(key: string): Promise<void>;
}

export class MissingObjectError extends Error {
  constructor() {
    super("Nothing is stored under this key");
    this.name = "MissingObjectError";
  }
}

const KEY = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** So no key can lead out of the folder. */
export function checkKey(key: string): void {
  if (!KEY.test(key)) throw new Error("Not a storage key");
}

let storage: FileStorageService | undefined;

export function getFileStorage(): FileStorageService {
  if (!storage) {
    const settings = getFileStorageSettings();
    storage = settings.type === "disk" ? new DiskStorage(settings.directory) : new S3Storage(settings);
  }
  return storage;
}
