import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { getScannerSettings } from "@/config/runtime";
import { DiskStorage } from "@/infrastructure/files/disk-storage";
import { MissingObjectError, type FileStorageService } from "@/infrastructure/files/file-storage";
import { S3Storage } from "@/infrastructure/files/s3-storage";
import { createClamavScanner } from "@/infrastructure/scanning/clamav";

import { makeDirectory, parts, readAll, testDisk, testS3 } from "../../helpers/files";

// Both storage adapters pass the same tests (Phase 11 D1 to D5), ported from the Knowledge Hub.

const adapters: Record<string, () => Promise<FileStorageService>> = {
  disk: async () => testDisk(),
  s3: testS3,
};

describe.each(Object.keys(adapters))("%s", (name) => {
  const made: [FileStorageService, string][] = [];
  async function start(): Promise<[FileStorageService, string]> {
    const pair: [FileStorageService, string] = [await adapters[name](), randomUUID()];
    made.push(pair);
    return pair;
  }
  afterEach(async () => {
    for (const [storage, key] of made.splice(0)) await storage.remove(key);
  });

  it("gives back exactly what it was given, also in parts", async () => {
    const [storage, key] = await start();
    const bytes = randomBytes(300_000);
    await storage.write(key, parts(bytes.subarray(0, 100_000), bytes.subarray(100_000)));
    expect((await readAll(await storage.read(key))).equals(bytes)).toBe(true);
    for (const [from, to] of [[0, 0], [5, 99], [299_990, 299_999]]) {
      const part = await readAll(await storage.read(key, { start: from, end: to }));
      expect(part.equals(bytes.subarray(from, to + 1))).toBe(true);
    }
  });

  it("keeps empty files, and files larger than a part", async () => {
    const [storage, key] = await start();
    await storage.write(key, parts());
    expect(await readAll(await storage.read(key))).toHaveLength(0);
    const [other, large] = await start();
    const block = randomBytes(1024 * 1024);
    await other.write(large, parts(...Array.from({ length: 20 }, () => block)));
    const found = await readAll(await other.read(large));
    expect(found).toHaveLength(20 * block.length);
    expect(found.subarray(-block.length).equals(block)).toBe(true);
  });

  it("stores nothing when the body fails, however late", async () => {
    for (const blocks of [0, 1, 12]) {
      const [storage, key] = await start();
      async function* broken() {
        for (let count = 0; count < blocks; count += 1) yield randomBytes(1024 * 1024);
        throw new Error("Connection lost");
      }
      await expect(storage.write(key, broken())).rejects.toThrow("Connection lost");
      await expect(storage.read(key)).rejects.toThrow(MissingObjectError);
    }
  });

  it("says when there is nothing, and removing nothing is fine", async () => {
    const [storage, key] = await start();
    await expect(storage.read(key)).rejects.toThrow(MissingObjectError);
    await storage.remove(key);
    await storage.write(key, parts("a"));
    await storage.remove(key);
    await storage.remove(key);
    await expect(storage.read(key)).rejects.toThrow(MissingObjectError);
  });

  it("refuses anything that isn't a key", async () => {
    const [storage] = await start();
    for (const key of ["../outside", "a/b", "", `${randomUUID()}/..`]) {
      await expect(storage.write(key, parts("a"))).rejects.toThrow("Not a storage key");
      await expect(storage.read(key)).rejects.toThrow("Not a storage key");
      await expect(storage.remove(key)).rejects.toThrow("Not a storage key");
    }
  });
});

it("disk leaves no temporary files, and nothing is in place before all of it arrived", async () => {
  const directory = makeDirectory();
  const storage = new DiskStorage(directory);
  const key = randomUUID();
  await storage.write(key, parts("a"));
  expect(existsSync(path.join(directory, key.slice(0, 2), key))).toBe(true);
  expect(readdirSync(path.join(directory, "incoming"))).toEqual([]);

  let began = () => {};
  const started = new Promise<void>((resolve) => (began = resolve));
  async function* slow() {
    yield Buffer.from("half");
    began();
    await new Promise(() => {});
  }
  const other = randomUUID();
  void storage.write(other, slow());
  await started;
  await expect(storage.read(other)).rejects.toThrow(MissingObjectError);
  expect(readdirSync(path.join(directory, "incoming"))).toEqual([other]);
});

it("an S3 server that can't be reached is an error, not a missing file", async () => {
  const storage = new S3Storage({
    type: "s3",
    bucket: "b",
    region: "us-east-1",
    endpoint: "http://127.0.0.1:1",
    credentials: { accessKeyId: "a", secretAccessKey: "b" },
  });
  const key = randomUUID();
  await expect(storage.write(key, parts("a"))).rejects.toThrow();
  await expect(storage.read(key)).rejects.not.toThrow(MissingObjectError);
});

// Needs a real scanner (CLAMAV_HOST), as described in the completion report.
it.skipIf(!getScannerSettings())("a real ClamAV tells clean from infected", async () => {
  const scanner = createClamavScanner(getScannerSettings()!);
  expect(await scanner(parts("hello ", "there"))).toBe(true);
  // The harmless test file every scanner knows, in two halves so this file isn't itself found.
  const eicar = ["X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-", "ANTIVIRUS-TEST-FILE!$H+H*"];
  expect(await scanner(parts(...eicar))).toBe(false);
  expect(await scanner(parts(randomBytes(5 * 1024 * 1024)))).toBe(true);
});
