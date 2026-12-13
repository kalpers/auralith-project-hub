import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, rmSync } from "node:fs";

/**
 * Runs `docker compose` on the production stack (deploy/compose.yml) with the test settings
 * (Phase 22 D18). Its project name keeps it apart from a real install or the development database.
 */
export function compose(...args: string[]): string {
  try {
    return execFileSync(
      "docker",
      ["compose", "--file", "deploy/compose.yml", "--env-file", "tests/release/release.env", "--profile", "database", ...args],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 600_000 },
    );
  } catch (error) {
    // Only the end of the output: it says why compose stopped. In full, image pull progress
    // filled the report and hid the cause.
    const { stderr, stdout } = error as { stderr?: string; stdout?: string };
    const tail = `${stdout ?? ""}${stderr ?? ""}`.trim().split("\n").slice(-40).join("\n");
    throw new Error(`docker compose ${args.join(" ")} failed:\n${tail}`, { cause: error });
  }
}

/** One of the tools, as an installer runs it: `docker compose run --rm tools <command>`. */
export function tools(...args: string[]): string {
  return compose("run", "--rm", "--no-deps", "tools", ...args);
}

/** Where the stack's backups go on this machine: BACKUP_DIRECTORY in release.env. */
export const BACKUP_FOLDER = ".local/release-backups";

/** An empty backup folder the image's user (1000) can write to, as the install guide asks. */
export function emptyBackupFolder(): void {
  rmSync(BACKUP_FOLDER, { recursive: true, force: true });
  mkdirSync(BACKUP_FOLDER, { recursive: true });
  chmodSync(BACKUP_FOLDER, 0o777);
}

/** Starts everything and waits until the web process is healthy behind the proxy. */
export function startStack(): void {
  compose("up", "--detach", "--wait", "--wait-timeout", "300", "--quiet-pull");
}

/** Stops the stack and removes its volumes: the database, files and certificates. */
export function removeStack(): void {
  compose("down", "--volumes", "--remove-orphans", "--timeout", "20");
}

/** The exit code of the one-shot migrate service's last run. */
export function migrateExitCode(): number {
  const rows = compose("ps", "--all", "--format", "json", "migrate")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { State: string; ExitCode: number });
  if (rows.length !== 1 || rows[0].State !== "exited") throw new Error("The migrate service has not finished");
  return rows[0].ExitCode;
}
