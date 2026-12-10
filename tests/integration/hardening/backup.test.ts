import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { getEnv } from "@/config/env";
import { postgresTool, requireTestDatabaseUrl, requireTestMigrationDatabaseUrl } from "@/config/tooling-env";
import type { Database } from "@/db";
import * as schema from "@/db/schema";
import {
  BackupError,
  FILES,
  restoreBackup,
  takeBackup,
  verifyBackup,
  type BackupSettings,
  type Manifest,
} from "@/infrastructure/backup/backup";
import type { FileStorageService } from "@/infrastructure/files/file-storage";
import type { Actor } from "@/modules/permissions/authorize";

import { actorFor, createUser } from "../../helpers/accounts";
import { readAll, testDisk, testS3, upload } from "../../helpers/files";
import { createTestItem } from "../../helpers/items";
import { createProjectRow, createSbuRow, grantRole } from "../../helpers/projects";
import { createEmptyTestDatabase, siblingTestDatabase } from "../../helpers/test-database";

// 17.3, Phase 20 D29: back up the shared test database, restore it beside it, and compare.

const tools = { pgDump: postgresTool("pg_dump"), pgRestore: postgresTool("pg_restore") };
const restored = siblingTestDatabase("restore");
const folder = () => mkdtempSync(path.join(tmpdir(), "auralith-backup-"));

let source: FileStorageService;
let writer: Actor;
let itemId: string;
let summary: string;
let objectIds: string[];
let backupFolder: string;
let manifest: Manifest;
const clients: postgres.Sql[] = [];

const settingsFor = (storage: FileStorageService, target = restored): BackupSettings => ({
  ownerUrl: target.ownerUrl,
  runtimeUrl: target.runtimeUrl,
  storage,
  tools,
});

function open(url: string): Database {
  const client = postgres(url, { max: 2, onnotice: () => {} });
  clients.push(client);
  return drizzle(client, { schema });
}

beforeAll(async () => {
  source = testDisk();
  const user = await createUser({ name: "Bea Backup" });
  writer = await actorFor(user);
  const sbu = await createSbuRow([], [user]);
  const project = await createProjectRow(sbu.id, user, "kanban");
  await grantRole(project.id, { type: "user", id: user.id }, "member");
  summary = "Backed up item";
  itemId = (await createTestItem(writer, project.id, { summary })).itemId;
  const first = await upload(source, writer, { itemId }, "first file", { name: "one.txt" });
  const second = await upload(source, writer, { itemId }, "second file", { name: "two.txt" });
  objectIds = [first.id, second.id];

  backupFolder = folder();
  manifest = await takeBackup(
    { ownerUrl: requireTestMigrationDatabaseUrl(), runtimeUrl: requireTestDatabaseUrl(), storage: source, tools },
    backupFolder,
  );
}, 120_000);

afterAll(async () => {
  for (const client of clients) await client.end();
});

describe("a backup", () => {
  it("holds the dump, every file this test stored, checksums and row counts", async () => {
    expect(existsSync(path.join(backupFolder, "database.dump"))).toBe(true);
    expect(manifest.files.length).toBeGreaterThanOrEqual(2);
    expect(manifest.rows.work_items).toBeGreaterThan(0);
    expect(manifest.rows.audit_events).toBeGreaterThan(0);
    expect(manifest.files.every((file) => /^[0-9a-f]{64}$/.test(file.sha256))).toBe(true);
    // Other test files stored their bytes elsewhere; their keys are listed as missing, not lost.
    expect(await verifyBackup({ tools }, backupFolder)).toMatchObject({
      problems: manifest.missing.map((key) => expect.stringContaining(key)),
    });
  });

  it("never holds APP_SECRET", () => {
    const secret = getEnv().APP_SECRET;
    expect(readFileSync(path.join(backupFolder, "manifest.json"), "utf8")).not.toContain(secret);
    expect(readFileSync(path.join(backupFolder, "database.dump")).includes(Buffer.from(secret))).toBe(false);
  });

  it("refuses a folder that isn't empty", async () => {
    await expect(
      takeBackup({ ...settingsFor(source), ownerUrl: requireTestMigrationDatabaseUrl() }, backupFolder),
    ).rejects.toThrow(BackupError);
  });
});

describe("restoring", () => {
  let target: FileStorageService;

  beforeAll(async () => {
    await createEmptyTestDatabase(restored.ownerUrl);
    target = await testS3();
    await restoreBackup(settingsFor(target), backupFolder);
  }, 120_000);

  it("brings back every row, and the runtime role can use it", async () => {
    const database = open(restored.runtimeUrl);
    const [item] = await database.select({ summary: schema.workItems.summary }).from(schema.workItems).where(eq(schema.workItems.id, itemId));
    expect(item.summary).toBe(summary);
    const rows = await database.select({ id: schema.auditEvents.id }).from(schema.auditEvents);
    expect(rows.length).toBe(manifest.rows.audit_events);
  });

  it("brings back every file's bytes, here from disk to S3", async () => {
    const database = open(restored.runtimeUrl);
    const found = await database
      .select({ key: schema.storedObjects.key, name: schema.itemAttachments.name })
      .from(schema.itemAttachments)
      .innerJoin(schema.storedObjects, eq(schema.storedObjects.id, schema.itemAttachments.storedObjectId))
      .where(eq(schema.itemAttachments.itemId, itemId));
    const texts = await Promise.all(found.map(async (row) => (await readAll(await target.read(row.key))).toString()));
    expect(texts.sort()).toEqual(["first file", "second file"]);
    expect(objectIds).toHaveLength(2);
  });

  it("keeps audit rows append-only for the runtime role after a restore", async () => {
    const database = open(restored.runtimeUrl);
    await expect(database.delete(schema.auditEvents)).rejects.toThrow();
  });

  it("refuses a database that already has tables", async () => {
    await expect(restoreBackup(settingsFor(testDisk()), backupFolder)).rejects.toThrow(/already has tables/);
  });

  it("refuses a file store that already holds the backup's files", async () => {
    const other = siblingTestDatabase("restore_twice");
    await createEmptyTestDatabase(other.ownerUrl);
    await expect(restoreBackup(settingsFor(target, other), backupFolder)).rejects.toThrow(/file store already holds/);
  });
});

describe("a damaged backup", () => {
  it("fails its checks, and can't be restored", async () => {
    const copy = folder();
    const original = backupFolder;
    // A copy, so the other tests keep a good backup.
    for (const name of ["manifest.json", "database.dump"]) {
      writeFileSync(path.join(copy, name), readFileSync(path.join(original, name)));
    }
    mkdirSync(path.join(copy, FILES));
    for (const file of manifest.files) {
      writeFileSync(path.join(copy, FILES, file.key), readFileSync(path.join(original, FILES, file.key)));
    }
    const damaged = manifest.files[0].key;
    writeFileSync(path.join(copy, FILES, damaged), "something else");

    const { problems } = await verifyBackup({ tools }, copy);
    expect(problems).toContain(`File ${damaged} has changed or is damaged.`);

    const other = siblingTestDatabase("restore_damaged");
    await createEmptyTestDatabase(other.ownerUrl);
    await expect(restoreBackup(settingsFor(testDisk(), other), copy)).rejects.toThrow(/failed its checks/);
  });

  it("is not a backup without its manifest", async () => {
    await expect(verifyBackup({ tools }, folder())).rejects.toThrow(/not an Auralith Project Hub backup/);
  });
});
