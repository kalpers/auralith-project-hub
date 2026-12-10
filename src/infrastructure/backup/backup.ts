import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

import postgres from "postgres";

import { toolEnv } from "@/config/tooling-env";
import { applyRoles } from "@/db/roles";
import { checkKey, MissingObjectError, type FileStorageService } from "@/infrastructure/files/file-storage";

/**
 * Backups of the database and files together (17.3, Phase 20 D24 to D29). A backup is a folder:
 * `database.dump` from pg_dump, `files/` with every stored object the dump refers to, and
 * `manifest.json` with checksums and row counts. It holds everything, content and password hashes
 * included, but never APP_SECRET or .env.
 */

export const MANIFEST = "manifest.json";
export const DUMP = "database.dump";
export const FILES = "files";
const FORMAT = 1;

export type BackupTools = { pgDump: string; pgRestore: string };

export type Manifest = {
  format: number;
  createdAt: string;
  appVersion: string;
  migrations: number;
  database: { file: string; bytes: number; sha256: string };
  files: { key: string; bytes: number; sha256: string }[];
  /** Keys the database refers to but storage didn't have when the backup ran. */
  missing: string[];
  rows: Record<string, number>;
};

export type BackupSettings = {
  /** The schema owner's URL. pg_dump, pg_restore and the snapshot run as the owner. */
  ownerUrl: string;
  /** The runtime role's URL, for setting the role up again after a restore. */
  runtimeUrl: string;
  storage: FileStorageService;
  tools: BackupTools;
  /** Where the project is, for its version and migrations. */
  projectDirectory?: string;
};

export class BackupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BackupError";
  }
}

/** pg_dump and pg_restore get the URL without its password, which goes in PGPASSWORD. */
function connection(url: string): { dbname: string; env: NodeJS.ProcessEnv } {
  const parsed = new URL(url);
  const password = decodeURIComponent(parsed.password);
  parsed.password = "";
  return { dbname: parsed.toString(), env: toolEnv({ PGPASSWORD: password }) };
}

/** Runs a PostgreSQL tool. Its own messages come back on failure; they never hold the password. */
async function run(tool: string, args: string[], env: NodeJS.ProcessEnv): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(tool, args, { env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (err += chunk.toString()));
    child.on("error", (error: NodeJS.ErrnoException) =>
      reject(
        new BackupError(
          error.code === "ENOENT"
            ? `${path.basename(tool)} was not found. Install the PostgreSQL 17 client tools, or set POSTGRES_BIN_DIR.`
            : `${path.basename(tool)} could not start.`,
        ),
      ),
    );
    child.on("close", (code) =>
      code === 0 ? resolve(out) : reject(new BackupError(`${path.basename(tool)} failed: ${err.trim().slice(0, 2000)}`)),
    );
  });
}

/** Writes a stream to a file while working out its SHA-256 and size. */
async function saveWithChecksum(source: AsyncIterable<Uint8Array> | NodeJS.ReadableStream, file: string) {
  const hash = createHash("sha256");
  let bytes = 0;
  const count = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      hash.update(chunk);
      bytes += chunk.length;
      done(null, chunk);
    },
  });
  await pipeline(source, count, createWriteStream(file, { flags: "wx" }));
  return { bytes, sha256: hash.digest("hex") };
}

async function checksumOf(file: string) {
  const hash = createHash("sha256");
  let bytes = 0;
  for await (const chunk of createReadStream(file) as AsyncIterable<Buffer>) {
    hash.update(chunk);
    bytes += chunk.length;
  }
  return { bytes, sha256: hash.digest("hex") };
}

function migrationsKnown(projectDirectory: string): Promise<number> {
  return readFile(path.join(projectDirectory, "drizzle", "migrations", "meta", "_journal.json"), "utf8").then(
    (text) => (JSON.parse(text) as { entries: unknown[] }).entries.length,
  );
}

async function projectVersion(projectDirectory: string): Promise<string> {
  const text = await readFile(path.join(projectDirectory, "package.json"), "utf8");
  return (JSON.parse(text) as { version: string }).version;
}

/** Tables in public and their rows, in one snapshot. */
async function countRows(sql: postgres.TransactionSql): Promise<Record<string, number>> {
  const tables = await sql<{ name: string }[]>`
    select tablename as name from pg_tables where schemaname = 'public' order by tablename`;
  const rows: Record<string, number> = {};
  for (const { name } of tables) {
    const [{ count }] = await sql<{ count: number }[]>`select count(*)::int as count from ${sql(name)}`;
    rows[name] = count;
  }
  return rows;
}

/**
 * Takes a backup into an empty or new folder. The database is dumped from one snapshot, and the
 * stored objects listed in that same snapshot are copied after. Released bytes stay in storage for
 * a day (Phase 20 D26), so none the dump refers to disappear meanwhile. The web process may keep running.
 */
export async function takeBackup(settings: BackupSettings, folder: string): Promise<Manifest> {
  const projectDirectory = settings.projectDirectory ?? process.cwd();
  if (existsSync(folder) && (await readdir(folder)).length > 0) {
    throw new BackupError("The backup folder must be empty or not exist yet.");
  }
  await mkdir(path.join(folder, FILES), { recursive: true });

  const sql = postgres(settings.ownerUrl, { max: 1, connect_timeout: 10, onnotice: () => {} });
  try {
    const { keys, rows, migrations } = await sql.begin("isolation level repeatable read read only", async (tx) => {
      const [{ snapshot }] = await tx<{ snapshot: string }[]>`select pg_export_snapshot() as snapshot`;
      const { dbname, env } = connection(settings.ownerUrl);
      // Same snapshot as the queries below, while this transaction stays open.
      await run(
        settings.tools.pgDump,
        ["--format=custom", "--no-owner", "--no-privileges", `--snapshot=${snapshot}`, `--file=${path.join(folder, DUMP)}`, `--dbname=${dbname}`],
        env,
      );
      // Attachments, images and profile photos all go through stored objects. One still being
      // uploaded has no size and no bytes to keep.
      const objects = await tx<{ key: string }[]>`
        select key::text as key from stored_objects where size is not null order by 1`;
      const [{ count }] = await tx<{ count: number }[]>`select count(*)::int as count from drizzle.__drizzle_migrations`;
      return { keys: objects.map((row) => row.key), rows: await countRows(tx), migrations: count };
    });

    const files: Manifest["files"] = [];
    const missing: string[] = [];
    for (const key of keys) {
      checkKey(key);
      let source;
      try {
        source = await settings.storage.read(key);
      } catch (error) {
        if (error instanceof MissingObjectError) {
          missing.push(key);
          continue;
        }
        throw error;
      }
      files.push({ key, ...(await saveWithChecksum(source, path.join(folder, FILES, key))) });
    }

    const manifest: Manifest = {
      format: FORMAT,
      createdAt: new Date().toISOString(),
      appVersion: await projectVersion(projectDirectory),
      migrations,
      database: { file: DUMP, ...(await checksumOf(path.join(folder, DUMP))) },
      files,
      missing,
      rows,
    };
    await writeFile(path.join(folder, MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`, { flag: "wx" });
    return manifest;
  } finally {
    await sql.end();
  }
}

export type VerifyResult = { manifest: Manifest; problems: string[] };

/** Checks every checksum and that pg_restore can read the dump. Changes nothing. */
export async function verifyBackup(settings: Pick<BackupSettings, "tools">, folder: string): Promise<VerifyResult> {
  const problems: string[] = [];
  let manifest: Manifest;
  try {
    manifest = JSON.parse(await readFile(path.join(folder, MANIFEST), "utf8")) as Manifest;
  } catch {
    throw new BackupError("manifest.json is missing or unreadable, so this is not an Auralith Project Hub backup.");
  }
  if (manifest.format !== FORMAT) throw new BackupError(`Backup format ${manifest.format} is not one this version reads.`);

  const check = async (file: string, expected: { bytes: number; sha256: string }, name: string) => {
    if (!existsSync(file)) return problems.push(`${name} is missing.`);
    const actual = await checksumOf(file);
    if (actual.sha256 !== expected.sha256 || actual.bytes !== expected.bytes) problems.push(`${name} has changed or is damaged.`);
  };
  await check(path.join(folder, manifest.database.file), manifest.database, "The database dump");
  for (const file of manifest.files) {
    checkKey(file.key);
    await check(path.join(folder, FILES, file.key), file, `File ${file.key}`);
  }
  if (problems.length === 0) {
    await run(settings.tools.pgRestore, ["--list", path.join(folder, manifest.database.file)], toolEnv()).catch(
      (error: Error) => problems.push(error.message),
    );
  }
  for (const key of manifest.missing) problems.push(`File ${key} was already missing from storage when the backup was taken.`);
  return { manifest, problems };
}

/**
 * Restores a verified backup into an empty database and a file store holding none of its files
 * (Phase 20 D25), then sets up the runtime role and checks every table's row count.
 */
export async function restoreBackup(settings: BackupSettings, folder: string): Promise<Manifest> {
  const projectDirectory = settings.projectDirectory ?? process.cwd();
  const { manifest, problems } = await verifyBackup(settings, folder);
  const damaged = problems.filter((problem) => !problem.includes("already missing"));
  if (damaged.length > 0) throw new BackupError(`The backup failed its checks:\n${damaged.join("\n")}`);
  if (manifest.migrations > (await migrationsKnown(projectDirectory))) {
    throw new BackupError("This backup is from a newer Auralith Project Hub. Restore it with that version or later.");
  }

  const sql = postgres(settings.ownerUrl, { max: 1, connect_timeout: 10, onnotice: () => {} });
  try {
    const [{ tables }] = await sql<{ tables: number }[]>`
      select count(*)::int as tables from pg_tables where schemaname in ('public', 'drizzle')`;
    if (tables > 0) throw new BackupError("The database already has tables. Restore only into an empty database.");
    for (const file of manifest.files) {
      const present = await settings.storage.read(file.key).then(
        (stream) => (stream.destroy(), true),
        (error: unknown) => {
          if (error instanceof MissingObjectError) return false;
          throw error;
        },
      );
      if (present) throw new BackupError("The file store already holds files from this backup. Restore only into an empty file store.");
    }

    const { dbname, env } = connection(settings.ownerUrl);
    await run(
      settings.tools.pgRestore,
      ["--no-owner", "--no-privileges", "--exit-on-error", "--single-transaction", `--dbname=${dbname}`, path.join(folder, manifest.database.file)],
      env,
    );
    await applyRoles(settings.ownerUrl, settings.runtimeUrl);
    // pg_restore leaves the tables without statistics, so queries are planned blind until
    // autovacuum gets to each table. Gathered at once instead (Phase 21 load runs).
    await sql`analyze`;

    for (const file of manifest.files) {
      const size = (await stat(path.join(folder, FILES, file.key))).size;
      if (size !== file.bytes) throw new BackupError(`File ${file.key} changed while restoring.`);
      await settings.storage.write(file.key, createReadStream(path.join(folder, FILES, file.key)));
    }

    const rows = await sql.begin((tx) => countRows(tx));
    const differ = Object.keys({ ...manifest.rows, ...rows }).filter((table) => manifest.rows[table] !== rows[table]);
    if (differ.length > 0) throw new BackupError(`Row counts differ after restoring: ${differ.join(", ")}.`);
    return manifest;
  } finally {
    await sql.end();
  }
}
