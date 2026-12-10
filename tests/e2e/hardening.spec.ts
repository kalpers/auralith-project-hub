import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type Page } from "@playwright/test";

import { testWebProcessEnv } from "../../src/config/tooling-env";

// The global lists and the audit viewer (areas 16.2, 16.3, Phase 20), the security headers (D17,
// D18) and "Data kept" (D22). A helper script makes the accounts through the real commands.

const PASSWORD = "correct horse battery";
const ORG_ADMIN = "olu.hard@example.com";
const SAM = "sam.hard@example.com";
const TIA = "tia.hard@example.com";
const MO = "mo.hard@example.com";
const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const COLD = { timeout: 60_000 };

test.describe.configure({ mode: "serial", retries: 0 });

let olu: Page;
let sam: Page;
let tia: Page;
let mo: Page;
let hiddenKey = "";
const violations: string[] = [];

async function signIn(browser: Browser, email: string) {
  const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 }, acceptDownloads: true })).newPage();
  page.on("console", (message) => {
    if (/Content Security Policy|Refused to (execute|load|apply)/i.test(message.text())) violations.push(`${page.url()}: ${message.text()}`);
  });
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

test.beforeAll(async ({ browser }) => {
  test.setTimeout(300_000);
  const output = run("tests/helpers/hardening-accounts.ts", ORG_ADMIN, SAM, TIA, MO, PASSWORD);
  hiddenKey = (JSON.parse(output.trim().split("\n").at(-1)!) as { hiddenKey: string }).hiddenKey;
  olu = await signIn(browser, ORG_ADMIN);
  sam = await signIn(browser, SAM);
  tia = await signIn(browser, TIA);
  mo = await signIn(browser, MO);
});

test("an organization admin edits priorities: add, rename, move, archive and restore (16.2)", async () => {
  test.setTimeout(240_000);
  await olu.goto("/admin/priorities", COLD);
  await expect(heading(olu)).toHaveText("Priorities");
  await expect(olu.getByRole("listitem", { name: "Priority: Medium" })).toContainText("Default");
  await expectAccessibleEverywhere(olu, "priorities");

  await olu.getByLabel("Name", { exact: true }).fill("Blocker");
  await olu.getByRole("button", { name: "Add priority" }).click();
  await expect(olu.getByRole("listitem", { name: "Priority: Blocker" })).toBeVisible(COLD);

  const row = olu.getByRole("listitem", { name: "Priority: Blocker" });
  await row.getByLabel("Name of Blocker").fill("Showstopper");
  await row.getByRole("button", { name: "Save name" }).click();
  await expect(olu.getByRole("listitem", { name: "Priority: Showstopper" })).toBeVisible(COLD);

  // Last in the list at first; one move up puts it before Lowest.
  const names = () => olu.getByRole("list", { name: "Priority list" }).getByRole("listitem").evaluateAll((items) => items.map((item) => item.getAttribute("aria-label")));
  expect((await names()).at(-1)).toBe("Priority: Showstopper");
  await olu.getByRole("button", { name: "Move Showstopper up" }).click();
  await expect.poll(async () => (await names()).at(-2), COLD).toBe("Priority: Showstopper");

  await olu.getByRole("button", { name: "Archive Showstopper" }).click();
  await expect(olu.getByRole("listitem", { name: "Priority: Showstopper" })).toContainText("Archived", COLD);
  // The default can't be archived: there is no button for it.
  await expect(olu.getByRole("button", { name: "Archive Medium" })).toHaveCount(0);
  await olu.getByRole("button", { name: "Restore Showstopper" }).click();
  await expect(olu.getByRole("listitem", { name: "Priority: Showstopper" })).not.toContainText("Archived", COLD);
  await olu.getByRole("button", { name: "Archive Showstopper" }).click();
  await expect(olu.getByRole("listitem", { name: "Priority: Showstopper" })).toContainText("Archived", COLD);
});

test("resolutions and link types have editors too (16.2)", async () => {
  test.setTimeout(240_000);
  await olu.goto("/admin/resolutions", COLD);
  await expect(heading(olu)).toHaveText("Resolutions");
  await expect(olu.getByRole("listitem", { name: "Resolution: Done" })).toContainText("Default");
  await olu.getByLabel("Name", { exact: true }).fill("Shipped");
  await olu.getByRole("button", { name: "Add resolution" }).click();
  await expect(olu.getByRole("listitem", { name: "Resolution: Shipped" })).toBeVisible(COLD);
  await expectAccessibleEverywhere(olu, "resolutions");

  await olu.goto("/admin/link-types", COLD);
  await expect(heading(olu)).toHaveText("Link types");
  await expect(olu.getByRole("listitem", { name: "Link type: Blocks" })).toContainText("Built in");
  await expect(olu.getByRole("button", { name: /Archive Blocks/ })).toHaveCount(0);
  await olu.getByLabel("Name", { exact: true }).fill("Supports");
  await olu.getByLabel("Phrase, such as blocks").fill("supports");
  await olu.getByLabel("Opposite phrase, such as is blocked by").fill("is supported by");
  await olu.getByRole("button", { name: "Add link type" }).click();
  await expect(olu.getByRole("listitem", { name: "Link type: Supports" })).toBeVisible(COLD);
  await expectAccessibleEverywhere(olu, "link types");
});

test("people without the permission can't open the list editors or the audit log", async () => {
  test.setTimeout(240_000);
  for (const path of ["/admin/priorities", "/admin/resolutions", "/admin/link-types", "/admin/audit"]) {
    const response = await mo.goto(path, COLD);
    expect(response?.status(), path).toBe(404);
  }
  const response = await mo.goto("/sbus/00000000-0000-4000-8000-000000000000/audit", COLD);
  expect(response?.status()).toBe(404);
});

test("the audit log shows what happened, filters it, and names a restricted item only as one (16.3)", async () => {
  test.setTimeout(300_000);
  await olu.goto("/admin/audit", COLD);
  await expect(heading(olu)).toHaveText("Audit log");
  await expect(olu.getByRole("cell", { name: "List entry added" }).first()).toBeVisible();
  // The restricted item's event is there, with no key, and no summary anywhere.
  await expect(olu.getByRole("cell", { name: "Item restricted" }).first()).toBeVisible();
  await expect(olu.getByRole("link", { name: "An item you can't open" }).first()).toBeVisible();
  await expect(olu.locator("body")).not.toContainText(hiddenKey);
  await expect(olu.locator("body")).not.toContainText("Secret mooring plan");
  await expectAccessibleEverywhere(olu, "audit log");

  await olu.getByLabel("Kind of event").selectOption("lists");
  await olu.getByRole("button", { name: "Show" }).click();
  await expect(olu).toHaveURL(/kind=lists/);
  await expect(olu.getByRole("cell", { name: "Item restricted" })).toHaveCount(0);
  await expect(olu.getByRole("cell", { name: "List entry added" }).first()).toBeVisible();

  const download = olu.waitForEvent("download");
  await olu.getByRole("button", { name: "Download as CSV" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^audit-log-\d{4}-\d{2}-\d{2}\.csv$/);
  const text = readFileSync((await file.path())!, "utf8");
  expect(text).toContain("List entry added");
  expect(text).not.toContain("Secret mooring plan");

  // The export is itself an event.
  await olu.goto("/admin/audit?kind=import-export", COLD);
  await expect(olu.getByRole("cell", { name: "Audit log exported" }).first()).toBeVisible();
});

test("an SBU admin sees only their own SBU's log, and the owner of the item may see its key", async () => {
  test.setTimeout(240_000);
  await sam.goto("/sbus", COLD);
  await sam.getByRole("link", { name: "Quayside" }).click();
  await sam.getByRole("link", { name: "Audit log of this SBU" }).click();
  await expect(heading(sam)).toContainText("Audit log: Quayside");
  await expect(sam.getByRole("cell", { name: "Item restricted" }).first()).toBeVisible();
  // Sam is let into the restricted item, so the key is shown to Sam.
  await expect(sam.getByRole("link", { name: hiddenKey }).first()).toBeVisible();
  // Nothing from the lists, which belong to no SBU.
  await expect(sam.getByRole("cell", { name: "List entry added" })).toHaveCount(0);
  await expectAccessibleEverywhere(sam, "SBU audit log");

  // Tia administers another SBU: not Quayside's log.
  await sam.goto("/sbus", COLD);
  const quaysideLink = await sam.getByRole("link", { name: "Quayside" }).getAttribute("href");
  const response = await tia.goto(`${quaysideLink}/audit`, COLD);
  expect(response?.status()).toBe(404);
});

test("the settings screen says how long data is kept (D22)", async () => {
  test.setTimeout(120_000);
  await olu.goto("/admin/settings", COLD);
  const table = olu.getByRole("table", { name: "How long each kind of data is kept" });
  await expect(table).toContainText("Audit log, item history and work logs");
  await expect(table).toContainText("Always");
  await expect(table).toContainText("Items in the trash");
  await expectAccessible(olu, "settings");
});

test("screens carry a Content Security Policy with a nonce, and no screen breaks it (D17, D18)", async () => {
  test.setTimeout(240_000);
  const response = await olu.goto("/admin/priorities", COLD);
  const headers = response!.headers();
  expect(headers["content-security-policy"]).toMatch(/script-src 'self' 'nonce-[A-Za-z0-9+/=]+' 'strict-dynamic'/);
  expect(headers["content-security-policy"]).toContain("frame-ancestors 'none'");
  expect(headers["x-content-type-options"]).toBe("nosniff");
  expect(headers["x-frame-options"]).toBe("DENY");
  expect(headers["referrer-policy"]).toBe("no-referrer");
  expect(headers["permissions-policy"]).toContain("camera=()");
  // A second request gets a different nonce.
  const again = await olu.goto("/admin/priorities", COLD);
  expect(again!.headers()["content-security-policy"]).not.toBe(headers["content-security-policy"]);
  for (const path of ["/", "/admin/audit", "/admin/link-types", "/search", "/projects/HARD/items"]) {
    await olu.goto(path, COLD);
  }
  await sam.goto("/projects/HARD/items", COLD);
  await expect(sam.getByRole("heading", { level: 1 })).toBeVisible();
  expect(violations).toEqual([]);
});
