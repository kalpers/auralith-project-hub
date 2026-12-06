import { execFileSync } from "node:child_process";

import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type Page } from "@playwright/test";

import { testWebProcessEnv } from "../../src/config/tooling-env";

// Search, saved filters, quick filters, quick find and bulk edit (area 8 and 4.5, Phase 14). A helper
// script runs bulk edits and makes notices at once, and waits for any the web process's worker took first.

const PASSWORD = "correct horse battery";
const ADMIN = "ada.search@example.com";
const FIRST = "ben.search@example.com";
const SECOND = "cara.search@example.com";
const KEY = "SRCH";
const OTHER = "SRCV";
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
  // The app bar stays on top while scrolling, and its quick find button counts as covering a
  // control scrolled under it (Phase 14). Check the page scrolled to the top, then scroll back.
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

const filterBox = (page: Page) => page.getByRole("textbox", { name: "Filter", exact: true });
const results = (page: Page) => page.getByRole("region", { name: "Results" });
/** Types a filter and presses Enter, again if the page hadn't hydrated yet and reset the box. */
async function submitFilter(page: Page, text: string) {
  await expect(async () => {
    await filterBox(page).fill(text);
    await filterBox(page).press("Enter");
    await expect(page).toHaveURL((url) => url.searchParams.get("q") === text, { timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
}
const search = async (page: Page, text: string) => {
  await page.goto(`/search?q=${encodeURIComponent(text)}`);
  await expect(filterBox(page)).toHaveValue(text);
};

test.beforeAll(async ({ browser }) => {
  test.setTimeout(300_000);
  run("tests/helpers/item-accounts.ts", ADMIN, FIRST, SECOND, PASSWORD, KEY, "Harbour Desk");
  run("tests/helpers/search-fixtures.ts", KEY, OTHER, FIRST, SECOND);
  admin = await signIn(browser, ADMIN);
  ben = await signIn(browser, FIRST);
  cara = await signIn(browser, SECOND);
});

test("a reader finds a story with the filter language and with the builder (8.1, 8.2, D1, D19)", async () => {
  await ben.goto("/search");
  await submitFilter(ben, `project = ${KEY} and text ~ gauge`);
  await expect(results(ben).getByRole("link", { name: "Calibrate the tide gauge" })).toBeVisible();
  await expect(ben.getByText("1 item", { exact: true })).toBeVisible();
  await expectAccessible(ben, "search");

  // The builder edits the same filter: add "type = Story".
  await expect(async () => {
    await ben.getByRole("button", { name: "Builder" }).click();
    await expect(ben.getByRole("list", { name: "Conditions" }).getByRole("listitem")).toHaveCount(2, { timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
  await ben.getByRole("button", { name: "Add condition" }).click();
  await ben.getByRole("combobox", { name: "Field of condition 3" }).selectOption({ label: "Type" });
  await ben.getByRole("combobox", { name: "Value of condition 3" }).fill("Story");
  await expectAccessible(ben, "filter builder");
  await ben.getByRole("search", { name: "Filter items" }).getByRole("button", { name: "Search" }).click();
  await expect(filterBox(ben)).toHaveValue(`project = ${KEY} and text ~ gauge and type = Story`, SAVED);
  await expect(results(ben).getByRole("link", { name: "Calibrate the tide gauge" })).toBeVisible();

  // A mistake shows where it is.
  await submitFilter(ben, "project =");
  await expect(ben.getByRole("search", { name: "Filter items" }).getByRole("alert")).toHaveText("Line 1, column 10: Expected a value, found the end.");
  await expectAccessible(ben, "filter mistake");
});

test("the list sorts by a header, takes chosen columns, pages, and opens the side panel (8.5, D14 to D18)", async () => {
  await search(ben, `project = ${KEY} and label = batch`);
  await expect(ben.getByText("120 items", { exact: true })).toBeVisible();
  await expect(ben.getByRole("navigation", { name: "Pages" })).toContainText("3");

  await results(ben).getByRole("link", { name: /^Summary\s*, sort$/ }).click();
  await expect(filterBox(ben)).toHaveValue(`project = ${KEY} and label = batch order by summary`, SAVED);
  await expect(results(ben).getByRole("row").nth(1)).toContainText("Batch item 001");
  await results(ben).getByRole("link", { name: /^Summary\s*, sort$/ }).click();
  await expect(filterBox(ben)).toHaveValue(`project = ${KEY} and label = batch order by summary desc`, SAVED);
  await expect(results(ben).getByRole("row").nth(1)).toContainText("Batch item 120");

  const columns = ben.getByRole("dialog", { name: "Columns" });
  await expect(async () => {
    await ben.getByRole("button", { name: "Columns" }).click();
    await expect(columns).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
  await columns.getByRole("checkbox", { name: "Labels" }).check();
  await expectAccessible(ben, "columns menu");
  await columns.getByRole("button", { name: "Apply" }).click();
  await expect(results(ben).getByRole("columnheader", { name: /Labels/ })).toBeVisible(SAVED);
  await expect(ben).toHaveURL(/columns=/);

  await results(ben).getByRole("link", { name: "Batch item 120" }).click();
  const panel = ben.getByRole("complementary", { name: `Item ${KEY}-122` });
  await expect(panel.getByRole("heading", { level: 2 })).toContainText("Batch item 120");
  await expectAccessible(ben, "side panel");
  await ben.keyboard.press("ArrowDown");
  await expect(ben.getByRole("complementary", { name: `Item ${KEY}-121` })).toBeVisible(SAVED);
});

test("a saved, shared filter shows each person only what they can view (8.3, 8.4, D20, D21)", async () => {
  await search(ben, `project = ${KEY} and summary ~ tide`);
  await expect(ben.getByText("2 items", { exact: true })).toBeVisible();
  await ben.getByText("Save this filter").click();
  await ben.getByRole("textbox", { name: "Name" }).fill("Tide work");
  await ben.getByRole("button", { name: "Save filter" }).click();
  await expect(ben.getByText("Saved filter Tide work.")).toBeVisible(SAVED);

  await ben.getByRole("link", { name: "Details and sharing" }).click();
  await expect(ben.getByRole("heading", { level: 1, name: "Tide work" })).toBeVisible();
  await ben.getByRole("group", { name: "Projects" }).getByRole("checkbox", { name: `Field work (${KEY})` }).check();
  await ben.getByRole("button", { name: "Save sharing" }).click();
  await expect(ben.getByRole("status")).toBeVisible(SAVED);
  await expectAccessible(ben, "filter details");

  await cara.goto("/filters");
  await expectAccessible(cara, "saved filters");
  await cara.getByRole("link", { name: "Details of Tide work" }).click();
  await expect(cara.getByText("Shared with you by Ben Bauer.")).toBeVisible();
  await cara.getByRole("link", { name: "Run filter" }).click();
  await expect(results(cara).getByRole("link", { name: "Calibrate the tide gauge" })).toBeVisible();
  await expect(cara.getByText("1 item", { exact: true })).toBeVisible();
  await expect(cara.getByText("Private tide notes")).toHaveCount(0);
});

test("an admin adds the shared filter as a quick filter on the backlog (4.5, D22)", async () => {
  await admin.goto(`/projects/${KEY}/settings/board`);
  await admin.getByRole("combobox", { name: "Quick filter 1" }).selectOption({ label: "Tide work (by Ben Bauer)" });
  await admin.getByRole("button", { name: "Save quick filters" }).click();
  await expect(admin.getByRole("combobox", { name: "Quick filter 1" })).toHaveValue(/.+/, SAVED);

  await cara.goto(`/projects/${KEY}/backlog`);
  await expect(cara.getByText("Batch item 001")).toBeVisible();
  const quick = cara.getByRole("button", { name: "Tide work" });
  await expect(async () => {
    await quick.click();
    await expect(quick).toHaveAttribute("aria-pressed", "true", { timeout: 3_000 });
  }).toPass({ timeout: 20_000 });
  await expect(cara.getByText("Calibrate the tide gauge")).toBeVisible(SAVED);
  await expect(cara.getByText("Batch item 001")).toHaveCount(0);
  await expectAccessible(cara, "backlog with a saved quick filter");
});

test("Ctrl+K finds an item by key and by words (8.7, D24)", async () => {
  await ben.goto("/");
  const find = ben.getByRole("combobox", { name: "Find items, projects and filters" });
  await expect(async () => {
    await ben.keyboard.press("Control+k");
    await expect(find).toBeFocused({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
  await find.fill(`${KEY}-1`);
  const options = ben.getByRole("listbox", { name: "Results" }).getByRole("option");
  await expect(options.first()).toContainText("Calibrate the tide gauge");
  await expectAccessible(ben, "quick find");
  await find.press("Enter");
  await ben.waitForURL(new RegExp(`/items/${KEY}-1$`));

  await expect(async () => {
    await ben.keyboard.press("Control+k");
    await expect(find).toBeFocused({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
  await find.fill("tide gau");
  await expect(options.first()).toContainText("Calibrate the tide gauge");
  await find.press("Enter");
  await ben.waitForURL(new RegExp(`/items/${KEY}-1$`));

  // Someone who can't view the restricted item doesn't find it.
  await cara.goto("/");
  const caraFind = cara.getByRole("combobox", { name: "Find items, projects and filters" });
  await expect(async () => {
    await cara.keyboard.press("Control+k");
    await expect(caraFind).toBeFocused({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
  await caraFind.fill("private tide");
  await expect(cara.getByRole("listbox", { name: "Results" }).getByRole("option")).toHaveText([/^Search for "private tide"/]);
});

test("a bulk edit of 121 items changes 120, reports the one skipped, and tells a watcher once (8.6, D25 to D29, C5)", async () => {
  test.setTimeout(120_000);
  await search(ben, "label = batch");
  await expect(ben.getByText("121 items", { exact: true })).toBeVisible();
  await ben.getByRole("link", { name: "Bulk edit all 121" }).click();
  await expect(ben.getByRole("heading", { level: 1, name: "Bulk edit" })).toBeVisible();
  await expect(async () => {
    await ben.getByRole("checkbox", { name: "Change priority" }).check();
    await expect(ben.getByRole("combobox", { name: "Priority" })).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
  await ben.getByRole("combobox", { name: "Priority" }).selectOption({ label: "High" });
  await expect(ben.getByText("1 change to 121 items.", { exact: false })).toBeVisible();
  await expectAccessible(ben, "bulk edit form");
  await ben.getByRole("button", { name: "Start bulk edit" }).click();
  await ben.waitForURL(/\/bulk\/[0-9a-f-]{36}$/, SAVED);
  await expect(ben.getByText("Waiting to start")).toBeVisible();

  run("tests/helpers/run-bulk-edits.ts");
  await expect(ben.getByText("Finished")).toBeVisible({ timeout: 15_000 });
  await expect(ben.getByText("121 of 121 done: 120 changed, 1 skipped.")).toBeVisible();
  const skipped = ben.getByRole("list", { name: "Skipped items" });
  await expect(skipped.getByRole("listitem")).toHaveCount(1);
  await expect(skipped).toContainText(`${OTHER}-1`);
  await expectAccessible(ben, "bulk edit result");

  await ben.getByRole("link", { name: "See the changed items" }).click();
  await expect(ben.getByText("120 items", { exact: true })).toBeVisible(SAVED);

  await cara.goto("/notifications");
  const notices = cara.getByRole("list", { name: "Unread notifications" }).getByRole("listitem");
  await expect(notices.filter({ hasText: "bulk edit" })).toHaveCount(1);
  await expect(notices.filter({ hasText: "bulk edit" })).toContainText("Ben Bauer changed 120 items in a bulk edit, including items you watch");
});
