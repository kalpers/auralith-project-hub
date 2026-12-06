import { execFileSync } from "node:child_process";

import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type Page } from "@playwright/test";

import { testWebProcessEnv } from "../../src/config/tooling-env";

const PASSWORD = "correct horse battery";
const ADMIN = "gil.board@example.com";
const FIRST = "hana.board@example.com";
const SECOND = "ivo.board@example.com";
const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
/** Live changes reach another browser within this (Phase 5 Tests, Phase 7 D20). */
const LIVE = { timeout: 2_000 };

// Tests share one database and build on each other.
test.describe.configure({ mode: "serial", retries: 0 });

let admin: Page;
let first: Page;
let second: Page;
let ids: { projectKey: string; sbuId: string };
let boardUrl: string;
const key = (n: number) => `${ids.projectKey}-${n}`;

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

/** A column, by the start of its heading: its name and then its count. */
const column = (page: Page, name: string) => page.getByRole("region", { name: new RegExp(`^${name}\\s*\\d`) });
const card = (page: Page, itemKey: string) => page.locator(`[data-testid="card"][data-key="${itemKey}"]`);

/** Drags a card by its handle with the mouse and drops it at the bottom of a column (D9). */
async function drag(page: Page, itemKey: string, to: string) {
  const from = await page.getByRole("button", { name: `Drag ${itemKey}`, exact: true }).boundingBox();
  const target = await column(page, to).boundingBox();
  if (!from || !target) throw new Error(`Can't drag ${itemKey} to ${to}`);
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 20, from.y + 20, { steps: 5 });
  await page.mouse.move(target.x + target.width / 2, target.y + target.height - 12, { steps: 12 });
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
    [
      "node_modules/tsx/dist/cli.mjs",
      "tests/helpers/item-accounts.ts",
      ADMIN,
      FIRST,
      SECOND,
      PASSWORD,
      "BRD",
      "Board Desk",
      "kanban",
    ],
    { env: testWebProcessEnv("dev"), encoding: "utf8" },
  );
  ids = JSON.parse(output.trim().split("\n").at(-1)!);
  boardUrl = `/projects/${ids.projectKey}/board`;
  admin = await signIn(browser, ADMIN);
  first = await signIn(browser, FIRST);
  second = await signIn(browser, SECOND);

  for (const summary of ["Sand the deck", "Oil the hinges", "Patch the roof"]) {
    await first.goto(`/projects/${ids.projectKey}/items/new`);
    await first.getByLabel("Type").selectOption({ label: "Task" });
    await first.getByLabel("Summary").fill(summary);
    await first.getByRole("button", { name: "Create item" }).click();
    await expect(first.getByRole("heading", { level: 1, name: summary })).toBeVisible();
  }
});

test("a Kanban project's board has a column per status, and new items start in the first (4.1, D3)", async () => {
  await first.goto(`/projects/${ids.projectKey}`);
  await first.getByRole("navigation", { name: "Project" }).getByRole("link", { name: "Board" }).click();
  await expect(first.getByRole("heading", { level: 1 })).toHaveText("Board");
  for (const name of ["Backlog", "Selected", "In progress", "In review", "Done"]) {
    await expect(column(first, name)).toBeVisible();
  }
  await expect(column(first, "Backlog").getByTestId("card")).toHaveCount(3);
  // Members don't get the settings.
  await expect(first.getByRole("link", { name: "Board settings" })).toHaveCount(0);
});

test("dragging a card moves the item, and another browser sees it within 2 seconds (4.2, 4.6, D9, D20)", async () => {
  await openLive(first, boardUrl);
  await openLive(second, boardUrl);
  await drag(first, key(1), "In progress");
  await expect(column(first, "In progress").locator(card(first, key(1)))).toBeVisible();
  await expect(column(second, "In progress").locator(card(second, key(1)))).toBeVisible(LIVE);
  await expect(column(second, "Backlog").getByTestId("card")).toHaveCount(2);

  // The item's history says it moved, as from the item screen.
  await first.goto(`/items/${key(1)}`);
  await first.getByRole("tab", { name: "History" }).click();
  await expect(first.getByText(/changed the status from\s*Backlog\s*to\s*In progress/)).toBeVisible();
});

test("a drag the workflow refuses puts the card back and says why (4.2, D10)", async () => {
  await admin.goto(`/projects/${ids.projectKey}/workflow`);
  const intoReview = admin.getByRole("group", { name: "Transition 4" });
  await expect(intoReview.getByRole("combobox", { name: "To", exact: true }).locator("option:checked")).toHaveText("In review");
  await intoReview.getByRole("checkbox", { name: "Due date" }).check();
  await admin.getByRole("button", { name: "Publish" }).click();
  await expect(admin.getByText("Published. Items use the new workflow now.")).toBeVisible();

  await openLive(first, boardUrl);
  await drag(first, key(1), "In review");
  await expect(first.getByRole("alert").filter({ hasText: "wasn't moved" })).toHaveText(
    `${key(1)} wasn't moved. Fill in due date first.`,
  );
  await expect(column(first, "In progress").locator(card(first, key(1)))).toBeVisible();
  await expect(column(first, "In review").getByTestId("card")).toHaveCount(0);
});

test("a card dropped into Done gets the default resolution (4.2, D11)", async () => {
  await drag(first, key(2), "Done");
  await expect(column(first, "Done").locator(card(first, key(2)))).toBeVisible();
  await expect(first.getByText(`${key(2)} moved to Done.`)).toBeAttached();
  await expect(column(second, "Done").locator(card(second, key(2)))).toBeVisible(LIVE);
  await first.goto(`/items/${key(2)}`);
  await expect(first.getByRole("complementary", { name: "Details" })).toContainText(/Resolution\s*Done/);
});

test("an administrator sets a column limit, and an open board marks the column over it (4.3, D6)", async () => {
  await openLive(first, boardUrl);
  await drag(first, key(3), "In progress");
  await expect(column(first, "In progress").getByTestId("card")).toHaveCount(2);

  await admin.goto(`/projects/${ids.projectKey}/settings/board`);
  await expect(admin.getByRole("heading", { level: 2, name: "Kanban board" })).toBeVisible();
  const third = admin.getByRole("listitem").filter({ has: admin.getByRole("textbox", { name: "Column 3 name" }) });
  await expect(third.getByRole("textbox", { name: "Column 3 name" })).toHaveValue("In progress");
  await third.getByRole("textbox", { name: "Limit" }).fill("1");
  await admin.getByRole("button", { name: "Save board" }).click();
  await expect(admin.getByText("The board is saved. Open boards show the change now.")).toBeVisible();

  const inProgress = column(first, "In progress");
  await expect(inProgress.getByText("Over limit")).toBeVisible(LIVE);
  await expect(inProgress.getByRole("heading")).toContainText("2 of 1");
  // A limit warns but doesn't stop a move.
  await expect(first.getByRole("button", { name: `Drag ${key(3)}`, exact: true })).toBeVisible();
});

test("swimlanes and quick filters change what the board shows, and stay in the address (4.4, 4.5, D17)", async () => {
  await first.getByLabel("Swimlanes").selectOption({ label: "Assignee" });
  await expect(first).toHaveURL(/lanes=assignee/);
  await expect(first.getByRole("heading", { level: 2, name: /^Unassigned/ })).toContainText("3 cards");

  await first.getByRole("button", { name: "Only mine" }).click();
  await expect(first).toHaveURL(/filter=mine/);
  await expect(first.getByRole("button", { name: "Only mine" })).toHaveAttribute("aria-pressed", "true");
  await expect(first.getByTestId("card")).toHaveCount(0);
  await expect(first.getByText("0 match the filters").first()).toBeVisible();

  await first.getByRole("button", { name: "Only mine" }).click();
  await expect(first.getByRole("button", { name: "Only mine" })).toHaveAttribute("aria-pressed", "false");
  await first.getByLabel("Swimlanes").selectOption({ label: "None" });
  await expect(first).toHaveURL(new RegExp(`${boardUrl}$`));
  await expect(first.getByTestId("card")).toHaveCount(3);
});

test("an administrator puts two statuses in one column; open boards update and a drop asks which (4.3, D5, D11)", async () => {
  await openLive(second, boardUrl);
  await admin.goto(`/projects/${ids.projectKey}/settings/board`);
  await admin.getByLabel("Column for Selected").selectOption({ label: "Backlog" });
  await admin.getByRole("button", { name: "Remove Selected" }).click();
  await admin.getByRole("button", { name: "Save board" }).click();
  await expect(admin.getByText("The board is saved. Open boards show the change now.")).toBeVisible();

  await expect(column(second, "Selected")).toHaveCount(0, LIVE);
  await drag(second, key(3), "Backlog");
  const choice = second.getByRole("group", { name: `Move ${key(3)} to which status in Backlog?` });
  // dnd-kit ignores clicks for 50 ms after a drop, so a click that fast is tried again. Picking
  // closes the question.
  await expect(async () => {
    await choice.getByRole("button", { name: "Selected", exact: true }).click({ timeout: 1_000 });
    await expect(choice).toBeHidden({ timeout: 500 });
  }).toPass();
  await expect(column(second, "Backlog").locator(card(second, key(3)))).toBeVisible();
  // What the board tells screen readers once the server has the move.
  await expect(second.getByText(`${key(3)} moved to Selected.`)).toBeAttached();
  await second.goto(`/items/${key(3)}`);
  await expect(
    second.getByRole("complementary", { name: "Details" }).getByRole("button", { name: "Status: Selected. Change status" }),
  ).toBeVisible();
});

test("on a phone, one column shows at a time and the card menu moves cards (4.8, D13)", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 320, height: 700 }, hasTouch: true, isMobile: true });
  await context.addCookies(await first.context().cookies());
  const phone = await context.newPage();
  await phone.goto(boardUrl);
  await expect(phone.getByRole("heading", { level: 1 })).toHaveText("Board");
  expect(await phone.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await expect(phone.getByRole("button", { name: `Drag ${key(1)}` })).toHaveCount(0);

  await phone.getByLabel("Column", { exact: true }).selectOption({ label: "In progress (1)" });
  await phone.getByRole("button", { name: `Move ${key(1)}, now In progress` }).click();
  await phone.getByRole("button", { name: /^Move to Backlog/ }).click();
  await expect(card(phone, key(1))).toHaveCount(0);
  await phone.getByLabel("Column", { exact: true }).selectOption({ label: "Backlog (2)" });
  await expect(card(phone, key(1))).toBeVisible();
  expect(await accessibilityProblems(phone, "board on a phone")).toEqual([]);
  await context.close();
});

test("restricting an item removes its card from another member's open board (12.5, D16)", async () => {
  await openLive(second, boardUrl);
  await expect(card(second, key(1))).toBeVisible();
  await first.goto(`/items/${key(1)}`);
  await first.getByText("Who can see this item").click();
  await first.getByRole("button", { name: "Restrict this item" }).click();
  await expect(first.getByText("Restricted", { exact: true })).toBeVisible();
  await expect(card(second, key(1))).toHaveCount(0, LIVE);
  // Counts leave it out too.
  await expect(column(second, "Backlog").getByRole("heading")).toContainText(/^Backlog\s*1\b/);
});

for (const mode of ["light", "dark"] as const) {
  test(`the board and its settings pass the accessibility check in ${mode} mode (D21)`, async () => {
    await admin.emulateMedia({ colorScheme: mode, reducedMotion: "reduce" });
    await admin.goto(boardUrl);
    await expect(admin.getByTestId("card").first()).toBeVisible();
    expect.soft(await accessibilityProblems(admin, `board (${mode})`)).toEqual([]);
    await admin.getByRole("button", { name: new RegExp(`^Move ${key(2)}`) }).click();
    expect.soft(await accessibilityProblems(admin, `card menu (${mode})`)).toEqual([]);
    await admin.keyboard.press("Escape");
    await admin.goto(`/projects/${ids.projectKey}/settings/board`);
    expect.soft(await accessibilityProblems(admin, `board settings (${mode})`)).toEqual([]);
  });
}
