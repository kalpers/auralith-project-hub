import { execFileSync } from "node:child_process";

import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type Page } from "@playwright/test";

import { testWebProcessEnv } from "../../src/config/tooling-env";

const PASSWORD = "correct horse battery";
const ADMIN = "ivo.timeline@example.com";
const FIRST = "uma.timeline@example.com";
const SECOND = "rui.timeline@example.com";
const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
/** Live changes reach another browser within this (Phase 5 Tests, Phase 9 D21). */
const LIVE = { timeout: 2_000 };

// Tests share one database and build on each other.
test.describe.configure({ mode: "serial", retries: 0 });

let admin: Page;
let first: Page;
let second: Page;
let ids: { projectKey: string; sbuId: string };
const key = (n: number) => `${ids.projectKey}-${n}`;
const timelineUrl = () => `/projects/${ids.projectKey}/timeline`;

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

const details = (page: Page) => page.getByRole("complementary", { name: "Details" });
const rowOf = (page: Page, itemKey: string) =>
  page.getByRole("list", { name: "Epics and their items" }).getByRole("listitem").filter({
    has: page.getByRole("link", { name: itemKey, exact: true }),
  });

/** Sets a row's dates through its menu (D15). */
async function editDates(page: Page, itemKey: string, start: string, due: string) {
  await rowOf(page, itemKey).getByRole("button", { name: `More for ${itemKey}` }).click();
  await page.getByRole("button", { name: "Edit dates" }).click();
  const dialog = page.getByRole("dialog", { name: `Dates of ${itemKey}` });
  await dialog.getByLabel("Start date").fill(start);
  await dialog.getByLabel("Due date").fill(due);
  await dialog.getByRole("button", { name: "Save dates" }).click();
  await expect(dialog).toHaveCount(0);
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
      "TLN",
      "Timeline Desk",
      "kanban",
    ],
    { env: testWebProcessEnv("dev"), encoding: "utf8" },
  );
  ids = JSON.parse(output.trim().split("\n").at(-1)!);
  admin = await signIn(browser, ADMIN);
  first = await signIn(browser, FIRST);
  second = await signIn(browser, SECOND);
});

test("a lead makes an epic, adds stories from it, and sees progress when one is done (6.1, 6.2, D5, D6)", async () => {
  await admin.goto(`/projects/${ids.projectKey}/items/new`);
  await admin.getByLabel("Type").selectOption({ label: "Epic" });
  // An epic has no epic of its own.
  await expect(admin.getByLabel("Epic (optional)")).toHaveCount(0);
  await admin.getByLabel("Summary").fill("Open the online shop");
  await admin.getByRole("button", { name: "Create item" }).click();
  await expect(admin).toHaveURL(new RegExp(`/items/${key(1)}$`));
  const children = admin.getByRole("list", { name: "Child items" });
  await expect(admin.getByText("No child items.")).toBeVisible();

  for (const summary of ["Build the cart", "Take card payments"]) {
    await admin.getByRole("link", { name: "Create child item" }).click();
    await expect(admin.getByRole("heading", { level: 1 })).toHaveText(`Create a child item of ${key(1)}`);
    await admin.getByLabel("Type").selectOption({ label: "Story" });
    await admin.getByLabel("Summary").fill(summary);
    await admin.getByRole("button", { name: "Create item" }).click();
    await expect(details(admin).getByRole("link", { name: key(1) })).toBeVisible();
    await admin.goto(`/items/${key(1)}`);
  }
  await expect(children.getByRole("listitem")).toHaveCount(2);
  await expect(admin.getByText("0 of 2 items done, none estimated")).toBeVisible();
  await expect(admin.getByTestId("live")).toHaveAttribute("data-state", "open");

  // A member finishes one; the lead's open epic screen counts it.
  await first.goto(`/items/${key(2)}`);
  await details(first).getByRole("button", { name: "Status: Backlog. Change status" }).click();
  await details(first).getByRole("button", { name: /^Move to Done/ }).click();
  await first.getByRole("button", { name: "Move to Done", exact: true }).click();
  await expect(details(first).getByRole("button", { name: "Status: Done. Change status" })).toBeVisible();
  await expect(admin.getByText("1 of 2 items done, none estimated")).toBeVisible(LIVE);
});

test("a member links one story as blocking the other, and a second browser sees it (2.6, D9, D10)", async () => {
  await openLive(second, `/items/${key(3)}`);
  await first.goto(`/items/${key(2)}`);
  await first.getByRole("button", { name: "Add link" }).click();
  await first.getByLabel("Link type").selectOption({ label: "blocks" });
  await first.getByLabel("Item", { exact: true }).fill(key(3));
  await first.getByRole("list", { name: "Items found" }).getByRole("button", { name: new RegExp(key(3)) }).click();
  // The comment editor's toolbar has a Link button too (Phase 12).
  await first.getByRole("region", { name: /^Links/ }).getByRole("button", { name: "Link", exact: true }).click();
  await expect(first.getByRole("list", { name: "blocks" }).getByRole("link", { name: key(3) })).toBeVisible();
  await expect(second.getByRole("list", { name: "is blocked by" }).getByRole("link", { name: key(2) })).toBeVisible(
    LIVE,
  );
});

test("the timeline shows the epic and its stories, flags a clash, and dragging changes the dates (6.3, 6.4, D14 to D16)", async () => {
  await admin.goto(`/projects/${ids.projectKey}`);
  await admin.getByRole("navigation", { name: "Project" }).getByRole("link", { name: "Timeline" }).click();
  await expect(admin.getByRole("heading", { level: 1 })).toHaveText("Timeline");
  await expect(rowOf(admin, key(1))).toContainText("No dates");
  await editDates(admin, key(1), "2027-01-04", "2027-03-26");
  await expect(rowOf(admin, key(1))).toContainText("4 Jan 2027 to 26 Mar 2027");
  await expect(admin.getByTestId(`bar-${key(1)}`)).toBeVisible();

  await admin.getByRole("button", { name: `Show the items of ${key(1)}` }).click();
  await expect(rowOf(admin, key(2))).toBeVisible();
  await expect(rowOf(admin, key(3))).toBeVisible();
  await editDates(admin, key(2), "2027-01-04", "2027-01-20");
  await editDates(admin, key(3), "2027-01-10", "2027-01-30");
  // Story 3 starts before its blocker ends: a red line and words for it.
  await expect(rowOf(admin, key(3))).toContainText(`Starts before ${key(2)} ends`);
  await expect(admin.getByTestId(`line-${key(2)}-${key(3)}`)).toHaveAttribute("data-clash", "yes");
  expect(await accessibilityProblems(admin, "timeline")).toEqual([]);

  // Drag story 3 eleven days later (8 pixels a day at Months).
  const bar = await admin.getByTestId(`bar-${key(3)}`).boundingBox();
  if (!bar) throw new Error("No bar to drag");
  await admin.mouse.move(bar.x + bar.width / 2, bar.y + bar.height / 2);
  await admin.mouse.down();
  await admin.mouse.move(bar.x + bar.width / 2 + 40, bar.y + bar.height / 2, { steps: 4 });
  await admin.mouse.move(bar.x + bar.width / 2 + 88, bar.y + bar.height / 2, { steps: 4 });
  await admin.mouse.up();
  await expect(rowOf(admin, key(3))).toContainText("21 Jan 2027 to 10 Feb 2027");
  await expect(admin.getByTestId(`line-${key(2)}-${key(3)}`)).toHaveAttribute("data-clash", "no");
  await expect(rowOf(admin, key(3))).not.toContainText("Starts before");

  await admin.goto(`/items/${key(3)}`);
  await expect(details(admin).getByText("21 Jan 2027")).toBeVisible();
  await expect(details(admin).getByText("10 Feb 2027")).toBeVisible();
  await admin.emulateMedia({ colorScheme: "dark" });
  await admin.goto(`${timelineUrl()}?open=1`);
  await expect(rowOf(admin, key(3))).toBeVisible();
  expect(await accessibilityProblems(admin, "timeline, dark")).toEqual([]);
  await admin.goto(`/items/${key(1)}`);
  expect(await accessibilityProblems(admin, "epic, dark")).toEqual([]);
  await admin.emulateMedia({ colorScheme: "light" });
});

test("restricting a story removes its bar, line and link from another person's open screens (12.5, D21)", async ({
  browser,
}) => {
  await openLive(second, `${timelineUrl()}?open=1`);
  await expect(rowOf(second, key(3))).toBeVisible();
  await expect(second.getByTestId(`line-${key(2)}-${key(3)}`)).toHaveCount(1);
  const linkScreen = await (await browser.newContext({ storageState: await second.context().storageState() })).newPage();
  await openLive(linkScreen, `/items/${key(2)}`);
  await expect(linkScreen.getByRole("list", { name: "blocks" }).getByRole("link", { name: key(3) })).toBeVisible();

  await first.goto(`/items/${key(3)}`);
  await first.getByText("Who can see this item").click();
  await first.getByRole("button", { name: "Restrict this item" }).click();
  await expect(first.getByText(/^Restricted by /)).toBeVisible();

  await expect(rowOf(second, key(3))).toHaveCount(0, LIVE);
  await expect(second.getByTestId(`line-${key(2)}-${key(3)}`)).toHaveCount(0);
  await expect(linkScreen.getByRole("link", { name: key(3) })).toHaveCount(0, LIVE);
  await expect(linkScreen.getByText("No links.")).toBeVisible();
  await linkScreen.context().close();
});

test("epics on the board's lanes and the backlog's panel (D18, D19)", async () => {
  await admin.goto(`/projects/${ids.projectKey}/board?lanes=epic`);
  await expect(admin.getByRole("heading", { level: 2, name: new RegExp(`^${key(1)} Open the online shop`) })).toBeVisible();

  // Kanban with a backlog shows the epics panel.
  await admin.goto(`/projects/${ids.projectKey}/settings/board`);
  await admin.getByLabel(/^Use a backlog/).check();
  await admin.getByRole("button", { name: "Save board" }).click();
  await expect(admin.getByText("The board is saved. Open boards show the change now.")).toBeVisible();
  await admin.goto(`/projects/${ids.projectKey}/backlog`);
  const epics = admin.getByRole("navigation", { name: "Epics" });
  await expect(epics.getByRole("link", { name: /Open the online shop/ })).toBeVisible();
  await epics.getByRole("link", { name: "No epic" }).click();
  await expect(admin).toHaveURL(/epic=none/);
  expect(await accessibilityProblems(admin, "backlog with epics")).toEqual([]);
});

test("on a phone, dates are edited from the row's menu (D15)", async ({ browser }) => {
  const phone = await signIn(browser, ADMIN, { width: 320, height: 700 });
  await phone.goto(`${timelineUrl()}?open=1`);
  await expect(phone.getByText("Each row's menu edits its dates.")).toBeVisible();
  expect(await phone.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await editDates(phone, key(2), "2027-01-05", "2027-01-21");
  await expect(rowOf(phone, key(2))).toContainText("5 Jan 2027 to 21 Jan 2027");
  expect(await accessibilityProblems(phone, "timeline on a phone")).toEqual([]);
  await phone.context().close();
});
