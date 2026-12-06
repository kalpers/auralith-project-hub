import { execFileSync } from "node:child_process";

import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type Page } from "@playwright/test";

import { testWebProcessEnv } from "../../src/config/tooling-env";

// Releases and components (areas 1.5 and 13, Phase 15). A helper script runs waiting release moves,
// rather than waiting for the web process's worker to poll.

const PASSWORD = "correct horse battery";
const ADMIN = "ada.release@example.com";
const FIRST = "ben.release@example.com";
const SECOND = "cara.release@example.com";
const KEY = "RELS";
const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
/** A page after saving, on a busy `next dev`. */
const SAVED = { timeout: 10_000 };

test.describe.configure({ mode: "serial", retries: 0 });

let admin: Page;
let ben: Page;
let cara: Page;

async function signIn(browser: Browser, email: string) {
  const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
  // A cold `next dev` may reload the page while it compiles; try again until signed in.
  await expect(async () => {
    await page.goto("/sign-in");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(PASSWORD);
    await page.getByRole("button", { name: "Sign in" }).click({ timeout: 10_000 });
    await expect(page.getByRole("heading", { level: 1, name: /^Welcome, / })).toBeVisible({ timeout: 10_000 });
  }).toPass({ timeout: 90_000 });
  return page;
}

async function expectAccessible(page: Page, label: string) {
  const scrolled = await page.evaluate(() => {
    const y = window.scrollY;
    window.scrollTo(0, 0);
    return y;
  });
  const results = await new AxeBuilder({ page }).withTags(WCAG).analyze();
  await page.evaluate((y) => window.scrollTo(0, y), scrolled);
  expect(
    results.violations.map(
      (violation) => `${label}: ${violation.id} (${violation.help}) at ${violation.nodes.slice(0, 3).map((node) => node.target.join(" ")).join(" | ")}`,
    ),
  ).toEqual([]);
}

const run = (script: string, ...args: string[]) =>
  execFileSync(process.execPath, ["node_modules/tsx/dist/cli.mjs", script, ...args], {
    env: testWebProcessEnv("dev"),
    encoding: "utf8",
  });

const heading = (page: Page) => page.getByRole("heading", { level: 1 });
const projectNav = (page: Page) => page.getByRole("navigation", { name: "Project" });
const details = (page: Page) => page.getByRole("complementary", { name: "Details" });

test.beforeAll(async ({ browser }) => {
  test.setTimeout(300_000);
  run("tests/helpers/item-accounts.ts", ADMIN, FIRST, SECOND, PASSWORD, KEY, "Release Desk");
  admin = await signIn(browser, ADMIN);
  ben = await signIn(browser, FIRST);
  cara = await signIn(browser, SECOND);
});

test("an administrator adds components with a default assignee (1.5, D1 to D3)", async () => {
  await admin.goto(`/projects/${KEY}`);
  await projectNav(admin).getByRole("link", { name: "Components" }).click();
  await expect(heading(admin)).toHaveText("Components");
  await expect(admin.getByText("This project has no components.")).toBeVisible();

  await admin.getByLabel("Name").fill("Harbour web");
  await admin.getByLabel("Description (optional)").fill("The public site");
  await admin.getByRole("combobox", { name: "Default assignee (optional)" }).fill("Cara");
  await admin.getByRole("listbox", { name: "Default assignee (optional): matches" }).getByRole("option", { name: /Cara Castillo/ }).click();
  await admin.getByRole("button", { name: "Create component" }).click();
  const list = admin.getByRole("list", { name: "Components" });
  await expect(list).toContainText("Harbour web", SAVED);
  await expect(list).toContainText("Default assignee: Cara Castillo");
  await expectAccessible(admin, "components");

  // A member sees the list but can't change it.
  await cara.goto(`/projects/${KEY}/components`);
  await expect(cara.getByRole("list", { name: "Components" })).toContainText("Harbour web");
  await expect(cara.getByRole("button", { name: "Create component" })).toHaveCount(0);
});

test("a release manager plans two versions (13.1, D6, D7)", async () => {
  await admin.goto(`/projects/${KEY}`);
  await projectNav(admin).getByRole("link", { name: "Releases" }).click();
  await expect(heading(admin)).toHaveText("Releases");
  for (const [name, day] of [
    ["Harbour 1.0", "2027-01-15"],
    ["Harbour 1.1", "2027-03-01"],
  ] as const) {
    await admin.goto(`/projects/${KEY}/releases`);
    await admin.getByLabel("Name").fill(name);
    await admin.getByLabel("Release date (optional)").fill(day);
    await admin.getByRole("button", { name: "Create version" }).click();
    await expect(heading(admin)).toHaveText(name, SAVED);
  }
  await admin.goto(`/projects/${KEY}/releases`);
  const unreleased = admin.getByRole("list", { name: "Unreleased versions", exact: true });
  await expect(unreleased.getByRole("link")).toHaveText(["Harbour 1.0", "Harbour 1.1"]);
  await expectAccessible(admin, "releases");
});

test("a member creates items with a component and fix version, given to its default assignee (D2, D19)", async () => {
  for (const summary of ["Fix the ferry timetable", "Add tide warnings"]) {
    await ben.goto(`/projects/${KEY}/items/new`);
    await ben.getByLabel("Summary").fill(summary);
    await ben.getByRole("group", { name: "Components (optional)" }).getByLabel("Harbour web").check();
    await ben.getByRole("group", { name: "Fix versions (optional)" }).getByLabel("Harbour 1.0").check();
    await ben.getByRole("button", { name: "Create item" }).click();
    await expect(heading(ben)).toHaveText(summary, SAVED);
  }
  await expect(details(ben)).toContainText("Cara Castillo");
  await expect(details(ben)).toContainText("Harbour web");
  await expect(details(ben)).toContainText("Harbour 1.0");

  // Change the affects version on the item screen.
  await ben.getByRole("button", { name: "Edit affects versions" }).click();
  await details(ben).getByLabel("Harbour 1.1").check();
  await details(ben).getByRole("button", { name: "Save", exact: true }).click();
  await expect(details(ben).getByRole("button", { name: "Edit affects versions" })).toBeVisible(SAVED);
  await expect(details(ben)).toContainText("Harbour 1.1");

  // The search finds them by version.
  await ben.goto(`/search?q=${encodeURIComponent('fix version = "Harbour 1.0"')}`);
  const results = ben.getByRole("region", { name: "Results" });
  await expect(results.getByRole("link", { name: "Fix the ferry timetable" })).toBeVisible();
  await expect(results.getByRole("link", { name: "Add tide warnings" })).toBeVisible();
});

test("a release manager releases a version and moves its unfinished items (13.3, 13.4, D14 to D17)", async () => {
  await admin.goto(`/projects/${KEY}/releases`);
  await admin.getByRole("link", { name: "Harbour 1.0" }).click();
  await expect(heading(admin)).toHaveText("Harbour 1.0");
  await expect(admin.getByRole("list", { name: "Items in this version" })).toContainText("Fix the ferry timetable");
  await expect(admin.getByText("0% done: 0 done, 0 in progress, 2 to do")).toBeVisible();
  await expect(admin.getByRole("button", { name: "Copy as text" })).toBeVisible();
  await expectAccessible(admin, "version");

  await expect(admin.getByRole("group", { name: "2 unfinished items you can see" })).toBeVisible();
  await admin.getByLabel("Move them to Harbour 1.1").check();
  await admin.getByRole("button", { name: "Release", exact: true }).click();
  // The release form gives way to the version's new state.
  await expect(admin.getByRole("main").getByText("Released", { exact: true })).toBeVisible(SAVED);
  await expect(admin.getByRole("button", { name: "Release", exact: true })).toHaveCount(0);
  run("tests/helpers/run-release-moves.ts");

  await admin.goto(`/projects/${KEY}/releases`);
  await expect(admin.getByRole("list", { name: "Released versions", exact: true })).toContainText("Harbour 1.0");
  await admin.getByRole("link", { name: "Harbour 1.1" }).click();
  await expect(admin.getByRole("list", { name: "Items in this version" })).toContainText("Fix the ferry timetable");
  await expect(admin.getByRole("list", { name: "Items in this version" })).toContainText("Add tide warnings");

  // A member sees the versions, but no release controls.
  await cara.goto(`/projects/${KEY}/releases`);
  await cara.getByRole("link", { name: "Harbour 1.1" }).click();
  await expect(heading(cara)).toHaveText("Harbour 1.1");
  await expect(cara.getByRole("button", { name: "Release", exact: true })).toHaveCount(0);
});

test("a released version is archived and leaves the choices (13.5, D9, D11)", async () => {
  await admin.goto(`/projects/${KEY}/releases`);
  await admin.getByRole("link", { name: "Harbour 1.0" }).click();
  await admin.getByRole("button", { name: "Archive" }).click();
  await expect(admin.getByRole("button", { name: "Unarchive" })).toBeVisible(SAVED);
  await admin.goto(`/projects/${KEY}/releases`);
  // Archived versions are collapsed (D18).
  await admin.getByText("Archived (1)").click();
  await expect(admin.getByRole("list", { name: "Archived versions", exact: true })).toContainText("Harbour 1.0");

  await ben.goto(`/projects/${KEY}/items/new`);
  const versions = ben.getByRole("group", { name: "Fix versions (optional)" });
  await expect(versions.getByLabel("Harbour 1.1")).toBeVisible();
  await expect(versions.getByLabel(/Harbour 1\.0/)).toHaveCount(0);
});
