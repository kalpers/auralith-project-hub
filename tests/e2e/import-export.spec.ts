import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type Page } from "@playwright/test";

import { testWebProcessEnv } from "../../src/config/tooling-env";

// Exporting a list to CSV and importing a CSV into a project (areas 17.1, 17.2, Phase 19).
// A helper script makes the accounts and the first items through the real commands.

const PASSWORD = "correct horse battery";
const ADMIN = "ada.csv@example.com";
const MEMBER = "ben.csv@example.com";
const ORG_ADMIN = "olu.csv@example.com";
const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
/** The first visit to a screen on a cold `next dev` compiles it. */
const COLD = { timeout: 60_000 };

test.describe.configure({ mode: "serial", retries: 0 });

let ada: Page;
let ben: Page;
let olu: Page;

async function signIn(browser: Browser, email: string) {
  const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 }, acceptDownloads: true })).newPage();
  await expect(async () => {
    await page.goto("/sign-in");
    await expect(page.getByRole("button", { name: "Sign in" })).toBeEnabled({ timeout: 90_000 });
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(PASSWORD);
    await page.getByRole("button", { name: "Sign in" }).click({ timeout: 10_000 });
    await expect(page.getByRole("heading", { level: 1, name: /^Welcome, / })).toBeVisible({ timeout: 60_000 });
  }).toPass({ timeout: 120_000 });
  return page;
}

async function expectAccessible(page: Page, label: string) {
  await page.waitForTimeout(500);
  const results = await new AxeBuilder({ page }).withTags(WCAG).analyze();
  expect(
    results.violations.map(
      (violation) => `${label}: ${violation.id} (${violation.help}) at ${violation.nodes.slice(0, 3).map((node) => node.target.join(" ")).join(" | ")}`,
    ),
  ).toEqual([]);
}

/** Axe in light and dark mode, and on a 320 px screen. */
async function expectAccessibleEverywhere(page: Page, label: string) {
  for (const mode of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: mode, reducedMotion: "reduce" });
    await expectAccessible(page, `${label} (${mode})`);
  }
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 800 });
  await expectAccessible(page, `${label} (320 px)`);
  await page.setViewportSize(size);
}

const run = (script: string, ...args: string[]) =>
  execFileSync(process.execPath, ["node_modules/tsx/dist/cli.mjs", script, ...args], {
    env: testWebProcessEnv("dev"),
    encoding: "utf8",
  });

const heading = (page: Page) => page.getByRole("heading", { level: 1 });
const folder = mkdtempSync(join(tmpdir(), "auralith-csv-"));

test.beforeAll(async ({ browser }) => {
  test.setTimeout(300_000);
  run("tests/helpers/import-accounts.ts", ADMIN, MEMBER, ORG_ADMIN, PASSWORD);
  ada = await signIn(browser, ADMIN);
  ben = await signIn(browser, MEMBER);
  olu = await signIn(browser, ORG_ADMIN);
});

test("exporting a list gives the shown columns and only items the reader can view (17.1)", async () => {
  test.setTimeout(240_000);
  await ben.goto("/projects/IMPA/items?columns=key,summary,status", COLD);
  await expect(ben.getByText("2 items")).toBeVisible();
  const download = ben.waitForEvent("download");
  await ben.getByRole("link", { name: "Export CSV" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^IMPA-\d{4}-\d{2}-\d{2}\.csv$/);
  const text = readFileSync((await file.path())!, "utf8");
  expect(text.split("\r\n")[0]).toBe("﻿Key,Summary,Status");
  expect(text).toContain("Mend the net");
  // A title that would run as a formula is guarded, and the item Ben can't view is not there.
  expect(text).toContain("'=SUM(1+1) in a title");
  expect(text).not.toContain("Private chart notes");

  // Ada can view all three.
  await ada.goto("/projects/IMPA/items?columns=key,summary", COLD);
  await expect(ada.getByText("3 items")).toBeVisible();
  const adaDownload = ada.waitForEvent("download");
  await ada.getByRole("link", { name: "Export CSV" }).click();
  expect(readFileSync((await (await adaDownload).path())!, "utf8")).toContain("Private chart notes");
});

test("importing a CSV: map, check without creating, start, and download the failed rows (17.2)", async () => {
  test.setTimeout(300_000);
  const csv = [
    "Summary,Type,Priority,Notes",
    "Print the buoy charts,Task,High,keep dry",
    "Order rope,Task,,",
    "Row with a wrong type,Spaceship,,",
  ].join("\r\n");
  const path = join(folder, "items.csv");
  writeFileSync(path, csv);

  await ben.goto("/projects/IMPA/import", COLD);
  await expect(heading(ben)).toContainText("Import items");
  await expectAccessibleEverywhere(ben, "import");
  await ben.getByLabel("CSV file").setInputFiles(path);
  await ben.getByRole("button", { name: "Upload and continue" }).click();
  await expect(ben).toHaveURL(/\/projects\/IMPA\/import\/[0-9a-f-]{36}$/, COLD);
  const runUrl = ben.url();
  await expect(ben.getByLabel("Column 1: Summary")).toHaveValue("summary");
  await expect(ben.getByLabel("Column 4: Notes")).toHaveValue("");
  await expect(ben.getByRole("table")).toContainText("Print the buoy charts");
  await expectAccessibleEverywhere(ben, "import mapping");

  await ben.getByRole("button", { name: "Check the file" }).click();
  // The form gives way to the progress notice once the check is queued.
  await expect(ben.getByRole("button", { name: "Check the file" })).toHaveCount(0, { timeout: 30_000 });
  run("tests/helpers/run-imports.ts");
  await expect(ben.getByText(/Checked: 2 rows would be created, 1 would fail/)).toBeVisible({ timeout: 30_000 });
  await expect(ben.getByText("Row 3, column Type: No such item type in this project.")).toBeVisible();
  await expect(ben.getByText("Spaceship")).toHaveCount(1); // only in the preview table, never in a message
  await expectAccessibleEverywhere(ben, "import checked");
  // Nothing was made by the check.
  await ben.goto("/projects/IMPA/items?columns=key,summary", COLD);
  await expect(ben.getByText("Print the buoy charts")).toHaveCount(0);

  await ben.goto(runUrl);
  await ben.getByRole("button", { name: "Start the import" }).click();
  run("tests/helpers/run-imports.ts");
  await expect(async () => {
    await ben.reload();
    await expect(ben.getByText("2 items created, 1 row failed.")).toBeVisible({ timeout: 5_000 });
  }).toPass({ timeout: 60_000 });
  await expectAccessibleEverywhere(ben, "import result");

  const download = ben.waitForEvent("download");
  await ben.getByRole("link", { name: "Download the failed rows" }).click();
  const failed = readFileSync((await (await download).path())!, "utf8");
  expect(failed).toContain("Summary,Type,Priority,Notes,Problem");
  expect(failed).toContain("Row with a wrong type");

  await ben.goto("/projects/IMPA/items?columns=key,summary", COLD);
  await expect(ben.getByText("Print the buoy charts")).toBeVisible();
  await expect(ben.getByText("Order rope")).toBeVisible();
});

test("someone without access to the project sees an import as a missing one (D8)", async () => {
  test.setTimeout(240_000);
  await ben.goto("/projects/IMPA/import");
  const link = ben.getByRole("list", { name: "Recent imports" }).getByRole("link").first();
  const address = new URL((await link.getAttribute("href"))!, "http://local.invalid").pathname;
  expect((await olu.goto(address, COLD))!.status()).toBe(404);
  expect((await olu.goto("/projects/IMPA/import"))!.status()).toBe(404);
  expect((await olu.request.get("/api/export?project=IMPA&columns=key")).status()).toBe(404);
  expect((await olu.request.get(`/api${address.replace("/projects/IMPA", "")}/failed`)).status()).toBe(404);
});
