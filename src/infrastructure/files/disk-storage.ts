import { once } from "node:events";
import { createReadStream } from "node:fs";
import { mkdir, open, rename, rm } from "node:fs/promises";
import path from "node:path";
import type { Readable } from "node:stream";

import { checkKey, MissingObjectError, type ByteRange, type FileStorageService } from "./file-storage";

const codeOf = (error: unknown) => (error as NodeJS.ErrnoException | null)?.code;

/** Files in a folder outside anything served (Phase 11 D3). */
export class DiskStorage implements FileStorageService {
  constructor(private readonly directory: string) {}

  private place(key: string): string {
    checkKey(key);
    return path.join(/*turbopackIgnore: true*/ this.directory, key.slice(0, 2), key);
  }

  private temporary(key: string): string {
    checkKey(key);
    return path.join(/*turbopackIgnore: true*/ this.directory, "incoming", key);
  }

  /** Written to a temporary name, flushed, then renamed, so a crash leaves no half file in place. */
  async write(key: string, body: AsyncIterable<Uint8Array>): Promise<void> {
    const [place, temporary] = [this.place(key), this.temporary(key)];
    await mkdir(path.dirname(temporary), { recursive: true });
    await mkdir(path.dirname(place), { recursive: true });
    try {
      const file = await open(temporary, "wx", 0o600);
      try {
        for await (const chunk of body) await file.writeFile(chunk);
        await file.sync();
      } finally {
        await file.close();
      }
      await rename(temporary, place);
    } catch (error) {
      await rm(temporary, { force: true });
      throw error;
    }
  }

  async read(key: string, range?: ByteRange): Promise<Readable> {
    // Not a FileHandle: Node ends the process when one is forgotten by a reader that left.
    const stream = createReadStream(this.place(key), { start: range?.start, end: range?.end });
    try {
      await once(stream, "open");
    } catch (error) {
      throw codeOf(error) === "ENOENT" ? new MissingObjectError() : error;
    }
    return stream;
  }

  async remove(key: string): Promise<void> {
    await rm(this.temporary(key), { force: true });
    await rm(this.place(key), { force: true });
  }
}
