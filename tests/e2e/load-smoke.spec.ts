import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { expect, test } from "@playwright/test";

import { loadPaths } from "../load/load-data";

/**
 * Keeps the load test working (Phase 21 D10): a small data set built through the commands, then a
 * one-minute run of 10 people on the production build, on its own port and database. Timings on a
 * shared machine say little, so this checks what must always hold: nothing hidden reaches anyone,
 * the person removed mid-run is cut off, and steps don't fail. In the browser tests, not the
 * integration tests, because it needs the production build, which CI makes after integration.
 */

test.describe.configure({ mode: "serial", retries: 0 });

const tsx = (script: string, args: string[]) =>
  // This process's environment, as the scripts read their settings from it and .env.
  spawnSync(process.execPath, ["node_modules/tsx/dist/cli.mjs", script, ...args], {
    encoding: "utf8",
    timeout: 12 * 60_000,
  });

type Results = {
  summaries: { steady: { kind: string; count: number; failures: number }[] };
  criteria: { what: string; met: boolean; measured: string }[];
  removals: { endedMs?: number; accessLost?: boolean; nextWriteRefused?: boolean }[];
  leaks: unknown[];
};

test("a short load run leaks nothing and cuts off a removed person", async () => {
  // CI builds first; locally, `npm run build` does.
  test.skip(!existsSync(".next/BUILD_ID"), "needs the production build");
  test.setTimeout(20 * 60_000);
  const built = tsx("tests/load/make-data.ts", ["--items", "400", "--people", "40", "--suffix", "smoke", "--no-backup"]);
  expect(built.status, built.stderr).toBe(0);

  // Timing criteria may miss on a busy machine, so the exit code isn't the verdict; the results are.
  const ran = tsx("tests/load/run-load.ts", [
    "--users", "10", "--minutes", "1", "--ramp", "0.5", "--stress", "0", "--settle", "0.5",
    "--data", "load_smoke", "--port", "3210", "--out", "smoke", "--no-restore",
  ]);
  expect(ran.error, ran.stderr).toBeUndefined();
  const results = JSON.parse(readFileSync(path.join(loadPaths("load_smoke").results, "smoke", "results.json"), "utf8")) as Results;

  expect(results.leaks).toEqual([]);
  expect(results.removals).toHaveLength(1);
  expect(results.removals[0]).toMatchObject({ accessLost: true, nextWriteRefused: true });
  expect(results.removals[0].endedMs).toBeLessThan(5_000);
  const errors = results.criteria.find((criterion) => criterion.what.startsWith("Errors"))!;
  expect(errors.met, errors.measured).toBe(true);
  const steps = results.summaries.steady.reduce((sum, summary) => sum + summary.count, 0);
  expect(steps).toBeGreaterThan(10);
});
