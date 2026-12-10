import { execFileSync } from "node:child_process";

import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type Page } from "@playwright/test";

import { testWebProcessEnv } from "../../src/config/tooling-env";

// Reports and dashboards (area 14, Phase 16). A helper script makes the sprints through the real
// commands, so their history is as the app writes it, and finishes an item for the live test.

const PASSWORD = "correct horse battery";
const ADMIN = "ada.report@example.com";
const FIRST = "ben.report@example.com";
const SECOND = "cara.report@example.com";
const KEY = "REPT";
const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
/** A page after saving, on a busy `next dev`. */
const SAVED = { timeout: 10_000 };
/** A report refreshes at most every 10 seconds while items change (C3). */
const LIVE = { timeout: 30_000 };

test.describe.configure({ mode: "serial", retries: 0 });

let ada: Page;
let cara: Page;
let dashboardUrl = "";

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

/**
 * The scheme changes on a page that is already open, and the pointer may rest on a button from the
 * last click. Axe reads computed colors, so let transitions finish and the hover end first, or it
 * can read a button half-way between its light and dark colors.
 */
async function settleStyles(page: Page) {
  await page.mouse.move(0, 0);
  await page.evaluate(
    () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 100)))),
  );
}

/** Axe in light and dark mode. */
async function expectAccessibleInBothModes(page: Page, label: string) {
  for (const mode of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: mode, reducedMotion: "reduce" });
    await settleStyles(page);
    await expectAccessible(page, `${label} (${mode})`);
  }
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
}

const run = (script: string, ...args: string[]) =>
  execFileSync(process.execPath, ["node_modules/tsx/dist/cli.mjs", script, ...args], {
    env: testWebProcessEnv("dev"),
    encoding: "utf8",
  });

const heading = (page: Page) => page.getByRole("heading", { level: 1 });
const projectNav = (page: Page) => page.getByRole("navigation", { name: "Project" });
const gadget = (page: Page, title: string | RegExp) => page.getByRole("region", { name: title });

test.beforeAll(async ({ browser }) => {
  test.setTimeout(300_000);
  run("tests/helpers/item-accounts.ts", ADMIN, FIRST, SECOND, PASSWORD, KEY, "Report Desk");
  ada = await signIn(browser, ADMIN);
  cara = await signIn(browser, SECOND);
  run("tests/helpers/report-fixtures.ts", "setup", KEY, ADMIN, FIRST, SECOND);
});

test("a lead opens velocity and burndown after a sprint completes (14.1, D5, D7, D8)", async () => {
  await ada.goto(`/projects/${KEY}`);
  await projectNav(ada).getByRole("link", { name: "Reports" }).click();
  await expect(heading(ada)).toHaveText("Reports");
  await expect(ada.getByRole("list", { name: "Reports" }).getByRole("link")).toHaveText([
    "Sprint burndown",
    "Velocity",
    "Sprint report",
    "Cumulative flow",
    "Created vs resolved",
    "Control chart",
  ]);
  await expectAccessibleInBothModes(ada, "reports");

  await ada.getByRole("link", { name: "Velocity" }).click();
  await expect(heading(ada)).toHaveText("Velocity");
  await expect(ada.getByTestId("velocity-average")).toHaveText("3");
  await ada.getByRole("button", { name: "Show as table" }).click();
  const table = ada.getByRole("table");
  await expect(table.getByRole("row", { name: /Sprint 1/ })).toContainText("5");
  await expect(table.getByRole("row", { name: /Sprint 1/ })).toContainText("3");
  await expectAccessibleInBothModes(ada, "velocity as a table");

  await ada.goto(`/projects/${KEY}/reports/burndown`);
  await expect(ada.getByRole("combobox", { name: "Sprint" })).toHaveValue(/.+/);
  await expect(ada.getByText("At the start: 16 remaining of 16.")).toBeVisible();
  await expect(ada.getByRole("img", { name: /Sprint 2: remaining story points/ })).toBeVisible();
  await expectAccessibleInBothModes(ada, "burndown");
  await ada.getByRole("button", { name: "Show as table" }).click();
  await expect(ada.getByRole("table")).toContainText("Guideline");
});

test("a reader's burndown and sprint report leave out the restricted bug (14.4)", async () => {
  await cara.goto(`/projects/${KEY}/reports/burndown`);
  await expect(cara.getByText("At the start: 8 remaining of 8.")).toBeVisible();
  await cara.goto(`/projects/${KEY}/reports/sprint`);
  await expect(cara.getByRole("heading", { name: /^Not completed/ })).toBeVisible();
  await expect(cara.getByText("Restricted harbour bug")).toHaveCount(0);
  await expect(cara.getByText("Log the tides")).toBeVisible();
  await expectAccessible(cara, "sprint report");

  await ada.goto(`/projects/${KEY}/reports/sprint`);
  await expect(ada.getByText("Restricted harbour bug")).toBeVisible();

  for (const report of ["cumulative-flow", "created-resolved", "control-chart"]) {
    await cara.goto(`/projects/${KEY}/reports/${report}`);
    await expect(cara.getByRole("button", { name: "Show", exact: true })).toBeVisible();
    await expectAccessible(cara, report);
    await cara.getByRole("button", { name: "Show as table" }).click();
    await expect(cara.getByRole("table")).toBeVisible();
  }
});

test("a burndown updates in a second browser after a card moves to Done (C3)", async () => {
  await cara.goto(`/projects/${KEY}/reports/burndown?unit=count`);
  await expect(cara.getByText("Latest: 3 remaining.")).toBeVisible();
  // Item 4 is "Fix the harbour lamp" in the running sprint.
  run("tests/helpers/report-fixtures.ts", "finish", KEY, ADMIN, FIRST, SECOND, "4");
  await expect(cara.getByText("Latest: 2 remaining.")).toBeVisible(LIVE);
});

test("a person builds a dashboard with each gadget type, moves one by keyboard and shares it (14.2, 14.3)", async () => {
  test.setTimeout(240_000);
  await ada.goto("/");
  await ada.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Dashboards" }).click();
  await expect(heading(ada)).toHaveText("Dashboards");
  await ada.getByLabel("Name").fill("Harbour board");
  await ada.getByRole("button", { name: "Create dashboard" }).click();
  await expect(heading(ada)).toHaveText("Harbour board", SAVED);
  dashboardUrl = ada.url().replace(/\?.*$/, "");

  const add = async (type: string, configure?: (dialog: ReturnType<Page["getByRole"]>) => Promise<void>) => {
    await ada.getByRole("button", { name: "Add gadget" }).click();
    const dialog = ada.getByRole("dialog", { name: "Add a gadget" });
    await dialog.getByRole("radio", { name: new RegExp(`^${type}`) }).check();
    if (configure) await configure(dialog);
    const before = await ada.locator("section[data-gadget]").count();
    await dialog.getByRole("button", { name: "Add gadget" }).click();
    await expect(dialog).toBeHidden(SAVED);
    await expect(ada.locator("section[data-gadget]")).toHaveCount(before + 1, SAVED);
  };
  await add("Filter results", async (dialog) => {
    await dialog.getByRole("combobox", { name: "Items from" }).selectOption({ label: `Field work (${KEY})` });
  });
  await expectAccessible(ada, "dashboard in edit mode");
  await add("Filter results", async (dialog) => {
    await dialog.getByRole("combobox", { name: "Items from" }).selectOption({ label: "Ada's private list" });
  });
  await add("Count by field", async (dialog) => {
    await dialog.getByRole("combobox", { name: "Items from" }).selectOption({ label: `Field work (${KEY})` });
    await dialog.getByRole("combobox", { name: "Count by" }).selectOption({ label: "Status category" });
  });
  await add("Assigned to me");
  await add("Activity", async (dialog) => {
    await dialog.getByRole("checkbox", { name: `Field work (${KEY})` }).check();
  });
  await add("Sprint burndown", async (dialog) => {
    await dialog.getByRole("combobox", { name: "Scrum project" }).selectOption({ label: `Field work (${KEY})` });
    await dialog.getByRole("radio", { name: "Item count" }).check();
  });
  await add("Created vs resolved", async (dialog) => {
    await dialog.getByRole("combobox", { name: "Items from" }).selectOption({ label: `Field work (${KEY})` });
  });
  await add("Text note", async (dialog) => {
    await dialog.getByRole("textbox", { name: "Text" }).fill("Tide tables: https://example.com/tides");
    await expectAccessible(ada, "add gadget dialog");
  });
  await expect(ada.locator("section[data-gadget]")).toHaveCount(8);
  await expect(gadget(ada, "Text note").getByRole("link", { name: "https://example.com/tides" })).toBeVisible();

  // Keyboard users move a gadget with its buttons; focus stays on the page and the move is said.
  const order = async () => ada.locator("section[data-gadget]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-gadget")));
  const before = await order();
  const up = ada.getByRole("button", { name: "Move Text note up" });
  await up.focus();
  await ada.keyboard.press("Enter");
  await expect.poll(order, SAVED).not.toEqual(before);
  await expect(ada.getByText("Text note moved up.")).toBeAttached();
  const moved = await order();
  await ada.getByRole("button", { name: "Move Text note to the column on the left" }).press("Enter");
  await expect(ada.getByText("Text note moved left.")).toBeAttached(SAVED);
  // The page reads itself again after each move, with the dashboard's new version for the forms.
  await expect.poll(order, SAVED).not.toEqual(moved);

  await ada.getByRole("group", { name: "Groups" }).getByLabel("Harbour readers").check();
  await ada.getByRole("button", { name: "Save sharing" }).click();
  await expect(ada.getByText("Sharing saved.")).toBeVisible(SAVED);
  await expectAccessibleInBothModes(ada, "dashboard in edit mode");

  await ada.getByRole("link", { name: "Done editing" }).click();
  await expect(ada.getByRole("link", { name: "Edit", exact: true })).toBeVisible();
  await expect(gadget(ada, `Filter results: Field work`)).toContainText("Restricted harbour bug");
  await expectAccessibleInBothModes(ada, "dashboard");
});

test("a group member sees the unshared-filter message and no restricted bug (D17, 14.4)", async () => {
  test.setTimeout(120_000);
  await cara.goto("/dashboards");
  await expect(cara.getByRole("list", { name: "Shared with me" })).toContainText("Harbour board");
  await expectAccessibleInBothModes(cara, "dashboards");
  await cara.getByRole("link", { name: "Harbour board" }).click();
  await expect(heading(cara)).toHaveText("Harbour board");
  await expect(cara.getByText("Shared with you by Ada Achebe.")).toBeVisible();
  await expect(cara.getByText("This gadget uses a filter that isn't shared with you.")).toBeVisible();
  await expect(cara.getByText("Ada's private list")).toHaveCount(0);
  await expect(cara.getByText("Restricted harbour bug")).toHaveCount(0);
  await expect(gadget(cara, `Filter results: Field work`)).toContainText("Log the tides");
  await expect(cara.getByRole("link", { name: "Edit", exact: true })).toHaveCount(0);
  await expectAccessibleInBothModes(cara, "shared dashboard");

  // Every chart can be read as a table.
  const switches = cara.getByRole("button", { name: /^Show as table/ });
  const count = await switches.count();
  expect(count).toBeGreaterThanOrEqual(3);
  for (let index = 0; index < count; index += 1) {
    await cara.getByRole("button", { name: /^Show as table/ }).first().click();
  }
  await expect(cara.getByRole("button", { name: /^Show as chart/ })).toHaveCount(count);
  await expectAccessible(cara, "shared dashboard as tables");

  // A copy is the reader's own.
  await cara.getByLabel("Name").fill("Cara's harbour board");
  await cara.getByRole("button", { name: "Save copy" }).click();
  await expect(heading(cara)).toHaveText("Cara's harbour board", SAVED);
  await expect(cara.getByRole("link", { name: "Edit", exact: true })).toBeVisible();
});

test("dashboards and reports reflow at 320 px (D16)", async ({ browser }) => {
  test.setTimeout(180_000);
  const context = await browser.newContext({ viewport: { width: 320, height: 640 } });
  const phone = await context.newPage();
  await phone.goto("/sign-in");
  await phone.getByLabel("Email").fill(ADMIN);
  await phone.getByLabel("Password").fill(PASSWORD);
  await phone.getByRole("button", { name: "Sign in" }).click();
  await expect(phone.getByRole("heading", { level: 1, name: /^Welcome, / })).toBeVisible(SAVED);
  for (const url of [dashboardUrl, `${dashboardUrl}?edit=1`, `/projects/${KEY}/reports/velocity`, `/projects/${KEY}/reports/burndown`]) {
    await phone.goto(url);
    await expect(heading(phone)).toBeVisible();
    expect(await phone.evaluate(() => document.documentElement.scrollWidth), url).toBeLessThanOrEqual(320);
    await expectAccessibleInBothModes(phone, `${url} on a phone`);
  }
  await context.close();
});
