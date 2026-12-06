import { execFileSync } from "node:child_process";

import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type Page } from "@playwright/test";

import { testWebProcessEnv } from "../../src/config/tooling-env";

const PASSWORD = "correct horse battery";
const ADMIN = "jo.backlog@example.com";
const FIRST = "kit.backlog@example.com";
const SECOND = "lev.backlog@example.com";
const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
/** Live changes reach another browser within this (Phase 5 Tests, Phase 8 D18). */
const LIVE = { timeout: 2_000 };

// Tests share one database and build on each other.
test.describe.configure({ mode: "serial", retries: 0 });

let admin: Page;
let first: Page;
let second: Page;
let ids: { projectKey: string; sbuId: string };
let backlogUrl: string;
let boardUrl: string;
const key = (n: number) => `${ids.projectKey}-${n}`;
const sprintName = () => `${ids.projectKey} Sprint 1`;

async function signIn(browser: Browser, email: string, viewport = { width: 1600, height: 900 }) {
  const page = await (await browser.newContext({ viewport })).newPage();
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { level: 1, name: /^Welcome, / })).toBeVisible();
  return page;
}

async function openLive(page: Page, url: string) {
  await page.goto(url);
  await expect(page.getByTestId("live")).toHaveAttribute("data-state", "open");
}

const section = (page: Page, title: string) =>
  page.locator(`[data-testid="backlog-section"][data-section="${title}"]`);
const row = (page: Page, itemKey: string) => page.locator(`[data-testid="backlog-row"][data-key="${itemKey}"]`);
const keysIn = (page: Page, title: string) =>
  section(page, title).getByTestId("backlog-row").evaluateAll((rows) => rows.map((r) => r.getAttribute("data-key")));

/** Drags a row by its handle with the mouse onto a section's heading (D10). */
async function drag(page: Page, itemKey: string, to: string) {
  const from = await page.getByRole("button", { name: `Drag ${itemKey}`, exact: true }).boundingBox();
  const target = await section(page, to).getByRole("heading", { level: 2 }).boundingBox();
  if (!from || !target) throw new Error(`Can't drag ${itemKey} to ${to}`);
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 20, from.y + 20, { steps: 5 });
  await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 12 });
  await page.mouse.up();
}

async function accessibilityProblems(page: Page, label: string): Promise<string[]> {
  // The app bar stays on top while scrolling, and its quick find button counts as covering a
  // control scrolled under it (Phase 14). Check the page scrolled to the top, then scroll back.
  const scrolled = await page.evaluate(() => {
    const y = window.scrollY;
    window.scrollTo(0, 0);
    return y;
  });
  const results = await new AxeBuilder({ page }).withTags(WCAG).analyze();
  await page.evaluate((y) => window.scrollTo(0, y), scrolled);
  return results.violations.map(
    (violation) =>
      `${label}: ${violation.id} (${violation.help}) at ${violation.nodes
        .slice(0, 3)
        .map((node) => node.target.join(" "))
        .join(" | ")}`,
  );
}

test.beforeAll(async ({ browser }) => {
  const output = execFileSync(
    process.execPath,
    ["node_modules/tsx/dist/cli.mjs", "tests/helpers/item-accounts.ts", ADMIN, FIRST, SECOND, PASSWORD, "BKL", "Backlog Desk"],
    { env: testWebProcessEnv("dev"), encoding: "utf8" },
  );
  ids = JSON.parse(output.trim().split("\n").at(-1)!);
  backlogUrl = `/projects/${ids.projectKey}/backlog`;
  boardUrl = `/projects/${ids.projectKey}/board`;
  admin = await signIn(browser, ADMIN);
  first = await signIn(browser, FIRST);
  second = await signIn(browser, SECOND);
});

test("a Scrum project's backlog makes items in place, and the board waits for a sprint (5.1, D8, D13, D16)", async () => {
  await first.goto(`/projects/${ids.projectKey}`);
  await first.getByRole("navigation", { name: "Project" }).getByRole("link", { name: "Backlog" }).click();
  await expect(first.getByRole("heading", { level: 1 })).toHaveText("Backlog");
  await expect(section(first, "Backlog")).toContainText("The backlog is empty.");
  // Members don't manage sprints.
  await expect(first.getByRole("button", { name: "Create sprint" })).toHaveCount(0);

  await section(first, "Backlog").getByRole("button", { name: "Create in Backlog" }).click();
  const summary = first.getByLabel("Summary of the new item in Backlog");
  for (const text of ["Sand the deck", "Oil the hinges", "Patch the roof"]) {
    await summary.fill(text);
    await first.getByRole("button", { name: "Create", exact: true }).click();
    await expect(section(first, "Backlog")).toContainText(text);
  }
  expect(await keysIn(first, "Backlog")).toEqual([key(1), key(2), key(3)]);
  await expect(section(first, "Backlog")).toContainText("3 items");

  await first.goto(boardUrl);
  await expect(first.getByText("No sprint is running, so the board is empty.")).toBeVisible();
});

test("an admin plans a sprint by menu, selection and dragging, and others see it live (5.2, D4, D10, D18)", async () => {
  await openLive(second, backlogUrl);
  await openLive(admin, backlogUrl);
  await admin.getByRole("button", { name: "Create sprint" }).click();
  await expect(section(admin, sprintName())).toBeVisible();
  await expect(section(second, sprintName())).toBeVisible(LIVE);

  // By a row's menu.
  await row(admin, key(2)).getByRole("button", { name: `Move ${key(2)}` }).click();
  await admin.getByRole("button", { name: sprintName(), exact: true }).click();
  await expect(row(admin, key(2))).toHaveCount(1);
  expect(await keysIn(admin, sprintName())).toEqual([key(2)]);
  await expect(section(second, sprintName()).locator(row(second, key(2)))).toBeVisible(LIVE);

  // By selecting rows and moving them together.
  await admin.getByLabel(`Select ${key(3)}`).check();
  await admin.getByRole("group", { name: "Selected items" }).getByLabel("Move the selected items to").selectOption({
    label: sprintName(),
  });
  await admin.getByRole("group", { name: "Selected items" }).getByRole("button", { name: "Move" }).click();
  await expect(section(admin, sprintName()).locator(row(admin, key(3)))).toBeVisible();
  // The row moves on screen at once; the move is saved once the backlog says so, and the
  // selection bar then closes, shifting the rows up. Drag only after that.
  await expect(admin.getByText(`${key(3)} moved to ${sprintName()}.`)).toBeAttached();
  await expect(admin.getByRole("group", { name: "Selected items" })).toHaveCount(0);
  await expect(section(second, sprintName()).locator(row(second, key(3)))).toBeVisible(LIVE);

  // By dragging a row onto the sprint. A page refresh from the last move can still land
  // mid-drag, so the drag is retried until the row stays in the sprint.
  await expect(async () => {
    if ((await section(admin, sprintName()).locator(row(admin, key(1))).count()) === 0) {
      await drag(admin, key(1), sprintName());
    }
    await expect(section(admin, sprintName()).locator(row(admin, key(1)))).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 15_000 });
  await expect(section(admin, "Backlog")).toContainText("The backlog is empty.");
  await expect(section(second, sprintName()).getByTestId("backlog-row")).toHaveCount(3, LIVE);

  // Ranked inside the sprint by the menu.
  const order = await keysIn(admin, sprintName());
  const last = order.at(-1)!;
  await row(admin, last).getByRole("button", { name: `Move ${last}` }).click();
  await admin.getByRole("button", { name: "To the top" }).click();
  await expect.poll(() => keysIn(admin, sprintName())).toEqual([last, ...order.slice(0, -1)]);
});

test("starting the sprint fills the board and its header (5.3, D5, D16)", async () => {
  await openLive(first, boardUrl);
  await section(admin, sprintName()).getByRole("button", { name: "Start sprint" }).click();
  const panel = admin.getByRole("group", { name: `Start ${sprintName()}` });
  await panel.getByLabel(/^Goal/).fill("A tidy shed.");
  await panel.getByRole("button", { name: "Start sprint" }).click();
  await expect(section(admin, sprintName()).getByText("Running")).toBeVisible();

  const header = first.getByRole("region", { name: "Active sprint" });
  await expect(header).toContainText(sprintName(), LIVE);
  await expect(header).toContainText("Goal: A tidy shed.");
  await expect(header).toContainText("14 days left");
  await expect(first.getByTestId("card")).toHaveCount(3);
  // Members can't complete it.
  await expect(header.getByRole("button", { name: "Complete sprint" })).toHaveCount(0);
  expect(await accessibilityProblems(first, "board with a sprint")).toEqual([]);
});

test("completing the sprint sends what isn't done back to the backlog (5.4, D6)", async () => {
  // One item is finished first, by its card's menu on the board.
  await first.goto(boardUrl);
  await first.getByRole("button", { name: new RegExp(`^Move ${key(1)}, now `) }).click();
  await first.getByRole("button", { name: /^Move to Done/ }).click();
  await expect(
    first.getByRole("region", { name: /^Done\s*\d/ }).locator(`[data-testid="card"][data-key="${key(1)}"]`),
  ).toBeVisible();
  // The card moves on screen at once; the move is saved once the board says so.
  await expect(first.getByText(`${key(1)} moved to Done.`)).toBeAttached();

  await admin.goto(boardUrl);
  const header = admin.getByRole("region", { name: "Active sprint" });
  await header.getByRole("button", { name: "Complete sprint" }).click();
  await expect(header).toContainText("1 item done, 2 items not done.");
  await header.getByLabel("The backlog").check();
  await header.getByRole("button", { name: "Complete sprint" }).click();
  await expect(admin.getByText("No sprint is running, so the board is empty.")).toBeVisible();

  await admin.goto(backlogUrl);
  expect((await keysIn(admin, "Backlog")).sort()).toEqual([key(2), key(3)].sort());
  await expect(section(admin, sprintName())).toHaveCount(0);
  await admin.goto(`/items/${key(2)}`);
  await admin.getByRole("tab", { name: "History" }).click();
  await expect(
    admin.getByText(new RegExp(String.raw`moved the item from\s*${sprintName()}\s*to\s*the backlog`)),
  ).toBeVisible();
});

test("the backlog is accessible and fits a phone (D10, D19)", async ({ browser }) => {
  await admin.goto(backlogUrl);
  expect(await accessibilityProblems(admin, "backlog")).toEqual([]);
  const phone = await signIn(browser, FIRST, { width: 320, height: 640 });
  await phone.goto(backlogUrl);
  await expect(phone.getByRole("heading", { level: 1 })).toHaveText("Backlog");
  expect(await phone.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  // On a phone rows move by their menu; there are no drag handles.
  await expect(phone.getByRole("button", { name: `Drag ${key(2)}` })).toHaveCount(0);
  await expect(row(phone, key(2)).getByRole("button", { name: `Move ${key(2)}` })).toBeVisible();
  expect(await accessibilityProblems(phone, "backlog on a phone")).toEqual([]);
});
