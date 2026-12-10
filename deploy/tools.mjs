// The production image's command-line tools (Phase 22 D1, D2, D8). Each is a bundle of the same
// code `npm run <script>` runs in development. Usage:
//   docker compose run --rm tools <command> [options]
import { spawnSync } from "node:child_process";
import path from "node:path";

const COMMANDS = {
  // Migrations and the runtime role, then the organization. What the `migrate` service runs.
  setup: [["migrate.cjs"], ["seed.cjs"]],
  migrate: [["migrate.cjs"]],
  seed: [["seed.cjs"]],
  "create-admin": [["create-admin.cjs"]],
  "recover-admin": [["recover-admin.cjs"]],
  backup: [["backup.cjs", "take"]],
  "backup-verify": [["backup.cjs", "verify"]],
  "backup-restore": [["backup.cjs", "restore"]],
};

const USAGE = `Usage: docker compose run --rm tools <command> [options]

  create-admin --email <address> --name "<name>"   the first administrator
  recover-admin --email <address> [--remove-two-step]
  backup --to /backups/<folder>
  backup-verify --from /backups/<folder>
  backup-restore --from /backups/<folder>         into an empty database and file store
  migrate | seed | setup                           what the migrate service runs
`;

const [command, ...options] = process.argv.slice(2);
const steps = COMMANDS[command];
if (!steps) {
  process.stderr.write(USAGE);
  process.exit(command ? 1 : 0);
}

for (const [file, ...fixed] of steps) {
  const result = spawnSync(process.execPath, [path.join(import.meta.dirname, file), ...fixed, ...options], { stdio: "inherit" });
  if (result.status !== 0) process.exit(result.status ?? 1);
}
