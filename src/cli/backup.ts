import path from "node:path";
import { parseArgs } from "node:util";

import { getEnv } from "../config/env";
import { loadLocalEnv, postgresTool, requireMigrationDatabaseUrl } from "../config/tooling-env";
import { BackupError, restoreBackup, takeBackup, verifyBackup, type BackupSettings } from "../infrastructure/backup/backup";
import { getFileStorage } from "../infrastructure/files/file-storage";
import { logger } from "../infrastructure/logging/logger";

// npm run backup -- --to <folder>
// npm run backup:verify -- --from <folder>
// npm run backup:restore -- --from <folder>
// See docs/Backups.md (17.3, Phase 20 D25).

const USAGE = {
  take: "npm run backup -- --to <folder>",
  verify: "npm run backup:verify -- --from <folder>",
  restore: "npm run backup:restore -- --from <folder>",
} as const;

function settings(): BackupSettings {
  return {
    ownerUrl: requireMigrationDatabaseUrl(),
    runtimeUrl: getEnv().DATABASE_URL,
    storage: getFileStorage(),
    tools: { pgDump: postgresTool("pg_dump"), pgRestore: postgresTool("pg_restore") },
  };
}

async function main() {
  const command = process.argv[2] as keyof typeof USAGE;
  if (!(command in USAGE)) throw new BackupError(`Usage: ${Object.values(USAGE).join("\n   or: ")}`);
  const { values } = parseArgs({ args: process.argv.slice(3), options: { to: { type: "string" }, from: { type: "string" } } });
  const folder = command === "take" ? values.to : values.from;
  if (!folder) throw new BackupError(`Usage: ${USAGE[command]}`);
  loadLocalEnv();
  const target = path.resolve(folder);

  if (command === "take") {
    const manifest = await takeBackup(settings(), target);
    process.stdout.write(`Backup written to ${target}: the database and ${manifest.files.length} files.\n`);
    if (manifest.missing.length > 0) {
      process.stdout.write(`Warning: ${manifest.missing.length} files the database refers to were already missing from storage.\n`);
    }
  } else if (command === "verify") {
    const { manifest, problems } = await verifyBackup(settings(), target);
    if (problems.length > 0) {
      process.stdout.write(`${problems.join("\n")}\n`);
      process.exitCode = 1;
      return;
    }
    process.stdout.write(`The backup from ${manifest.createdAt} is complete: the database and ${manifest.files.length} files.\n`);
  } else {
    const manifest = await restoreBackup(settings(), target);
    process.stdout.write(
      `Restored the backup from ${manifest.createdAt}: the database and ${manifest.files.length} files. Run npm run db:migrate next.\n`,
    );
  }
}

main().catch((error: unknown) => {
  process.exitCode = 1;
  if (error instanceof BackupError) process.stderr.write(`${error.message}\n`);
  else logger.error("Backup command failed", { error });
});
