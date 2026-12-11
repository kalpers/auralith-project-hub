import { spawn } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { loadLocalEnv, TEST_GITHUB_KEY_FILE, TEST_GITHUB_PORT, testWebProcessEnv } from "../../src/config/tooling-env";
import { startFakeGitHub } from "./fake-github";
import { recreateTestDatabase } from "./test-database";

async function main() {
  const mode = process.argv[2] === "start" ? "start" : "dev";
  loadLocalEnv();
  await recreateTestDatabase();
  // The GitHub App key the web process signs with, made once, and the fake GitHub it calls (Phase 23).
  if (!existsSync(TEST_GITHUB_KEY_FILE)) {
    mkdirSync(path.dirname(TEST_GITHUB_KEY_FILE), { recursive: true });
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    writeFileSync(TEST_GITHUB_KEY_FILE, privateKey.export({ type: "pkcs8", format: "pem" }));
  }
  const github = await startFakeGitHub({ port: TEST_GITHUB_PORT });

  const child = spawn(
    process.execPath,
    ["node_modules/next/dist/bin/next", mode, "-H", "127.0.0.1", "-p", "3200"],
    { stdio: "inherit", env: testWebProcessEnv(mode) },
  );
  child.on("exit", (code) => {
    void github.close();
    process.exit(code ?? 1);
  });
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => child.kill());
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Unknown error");
  process.exit(1);
});
