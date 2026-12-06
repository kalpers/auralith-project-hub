import { execFileSync } from "node:child_process";

import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type Page } from "@playwright/test";

import { testWebProcessEnv } from "../../src/config/tooling-env";

// Notifications and watching (area 11, Phase 13): watching an item, the bell and its count, mention,
// assignment and grouped change notices, opening one at its comment, a restriction hiding notices,
// email choices and the organization's time zone. The web process's worker makes notices every 5
// seconds; a helper script makes waiting ones at once, and waits for any the worker took first.

const PASSWORD = "correct horse battery";
const ADMIN = "ada.notice@example.com";
const FIRST = "ben.notice@example.com";
const SECOND = "cara.notice@example.com";
const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
/** A person's own page after saving, on a busy `next dev`. */
const SAVED = { timeout: 10_000 };

test.describe.configure({ mode: "serial", retries: 0 });

let admin: Page;
let ben: Page;
let cara: Page;
let projectKey: string;
let itemUrl: string;
let itemKey: string;

async function signIn(browser: Browser, email: string, viewport = { width: 1400, height: 900 }) {
  const page = await (await browser.newContext({ viewport })).newPage();
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { level: 1, name: /^Welcome, / })).toBeVisible();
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
  expect(results.violations.map((violation) => `${label}: ${violation.id} (${violation.help})`)).toEqual([]);
}

const run = (script: string, ...args: string[]) =>
  execFileSync(process.execPath, ["node_modules/tsx/dist/cli.mjs", script, ...args], {
    env: testWebProcessEnv("dev"),
    encoding: "utf8",
  });
const deliver = () => run("tests/helpers/deliver-notices.ts");

const watching = (page: Page) => page.getByRole("region", { name: "Watching" });
const bell = (page: Page) => page.getByRole("banner").getByRole("link", { name: /^Notifications/ });
const unread = (page: Page) => page.getByRole("list", { name: "Unread notifications" });
const newComment = (page: Page) => page.getByRole("textbox", { name: "New comment" });

test.beforeAll(async ({ browser }) => {
  test.setTimeout(120_000);
  const output = run("tests/helpers/item-accounts.ts", ADMIN, FIRST, SECOND, PASSWORD, "NTC", "Notice Desk", "scrum", "org-admin");
  projectKey = (JSON.parse(output.trim().split("\n").at(-1)!) as { projectKey: string }).projectKey;
  admin = await signIn(browser, ADMIN);
  ben = await signIn(browser, FIRST);
  cara = await signIn(browser, SECOND);

  await ben.goto(`/projects/${projectKey}/items/new`);
  await ben.getByLabel("Type").selectOption({ label: "Task" });
  await ben.getByLabel("Summary").fill("Calibrate the flow meter");
  await ben.getByRole("button", { name: "Create item" }).click();
  await ben.waitForURL(/\/items\/NTC-\d+$/);
  itemUrl = new URL(ben.url()).pathname;
  itemKey = itemUrl.split("/").at(-1)!;
});

test("the reporter watches their item; another member starts watching it (11.1, D1, D5)", async () => {
  await ben.goto(itemUrl);
  await expect(watching(ben)).toContainText("You're watching this item.");
  await expect(watching(ben)).toContainText("1 person watching");

  await cara.goto(itemUrl);
  await expect(watching(cara)).toContainText("You're not watching this item.");
  await watching(cara).getByRole("button", { name: "Watch" }).click();
  await expect(watching(cara).getByRole("button", { name: "Stop watching" })).toBeVisible(SAVED);
  await expect(watching(cara)).toContainText("2 people watching");
  await watching(cara).getByText("2 people watching").click();
  await expect(watching(cara).getByRole("listitem")).toHaveText(["Ben Bauer", "Cara Castillo"]);
  await expectAccessible(cara, "item with watchers");
});

test("a mention shows on the bell; opening it lands on the comment and marks it read (11.2, 11.3, D8, D18)", async () => {
  await ben.goto(itemUrl);
  await newComment(ben).click();
  await newComment(ben).pressSequentially("Readings drift, @Car");
  await ben.getByRole("listbox", { name: "People to mention" }).getByRole("option", { name: "Cara Castillo" }).click();
  await newComment(ben).pressSequentially("can you look?");
  await ben.getByRole("button", { name: "Comment", exact: true }).click();
  await expect(ben.getByRole("list", { name: "Comments" })).toContainText("can you look?", SAVED);
  deliver();

  // The count comes with the next page load (D17).
  await cara.goto("/");
  await expect(bell(cara)).toHaveAccessibleName("Notifications, 1 unread");
  await bell(cara).click();
  const notice = unread(cara).getByRole("button", { name: /mentioned you in a comment/ });
  await expect(notice).toContainText(`Ben Bauer mentioned you in a comment on ${itemKey} Calibrate the flow meter`);
  // One notice: the mention is the most specific reason, though Cara watches too (D9).
  await expect(unread(cara).getByRole("listitem")).toHaveCount(1);
  await expect(unread(cara)).toContainText("Readings drift");
  await expectAccessible(cara, "notifications");

  await notice.click();
  await cara.waitForURL(new RegExp(`${itemUrl}#comment-`));
  const anchor = new URL(cara.url()).hash.slice(1);
  await expect(cara.locator(`[id="${anchor}"]`)).toContainText("can you look?");
  await cara.goto("/notifications");
  await expect(cara.getByText("No unread notifications.")).toBeVisible();
  await expect(bell(cara)).toHaveAccessibleName("Notifications");
});

test("field changes within two minutes make one notice; an assignment makes its own (11.2, D6, D10)", async () => {
  await cara.goto(itemUrl);
  await cara.getByLabel("Priority").selectOption({ label: "High" });
  await expect(cara.getByLabel("Priority").locator("option:checked")).toHaveText("High", SAVED);
  await cara.getByLabel("Priority").selectOption({ label: "Highest" });
  await expect(cara.getByLabel("Priority").locator("option:checked")).toHaveText("Highest", SAVED);
  deliver();

  await ben.goto("/notifications");
  await expect(unread(ben).getByRole("listitem")).toHaveCount(1);
  await expect(unread(ben)).toContainText(`Cara Castillo changed Priority on ${itemKey} Calibrate the flow meter`);
  await ben.getByRole("button", { name: "Mark all read" }).click();
  await expect(ben.getByText("No unread notifications.")).toBeVisible(SAVED);

  await ben.goto(itemUrl);
  await ben.getByRole("button", { name: "Change assignee" }).click();
  await ben.getByRole("combobox", { name: "Assign to" }).pressSequentially("Car");
  await ben.getByRole("listbox", { name: "Assign to: matches" }).getByRole("option", { name: /Cara Castillo/ }).click();
  await expect(ben.getByRole("button", { name: "Unassign" })).toBeVisible(SAVED);
  deliver();
  await cara.goto("/notifications");
  await expect(unread(cara)).toContainText(`Ben Bauer assigned ${itemKey} Calibrate the flow meter to you`);
});

test("someone who stops watching hears no more (11.1, D3)", async () => {
  await ben.goto(itemUrl);
  await watching(ben).getByRole("button", { name: "Stop watching" }).click();
  await expect(watching(ben).getByRole("button", { name: "Watch" })).toBeVisible(SAVED);

  await cara.goto(itemUrl);
  await cara.getByLabel("Priority").selectOption({ label: "Low" });
  await expect(cara.getByLabel("Priority").locator("option:checked")).toHaveText("Low", SAVED);
  deliver();
  await ben.goto("/notifications");
  await expect(ben.getByText("No unread notifications.")).toBeVisible();
});

test("a restriction hides the notices about the item from those left out (D15)", async () => {
  await cara.goto("/notifications?show=all");
  await expect(cara.getByRole("list", { name: "All notifications" })).toContainText(itemKey);

  await ben.goto(itemUrl);
  await ben.getByText("Who can see this item").click();
  await ben.getByRole("button", { name: "Restrict this item" }).click();
  await expect(ben.getByText(/^Restricted by Ben Bauer on/)).toBeVisible(SAVED);

  await cara.goto("/notifications?show=all");
  await expect(cara.getByText("No notifications in the last 90 days.")).toBeVisible();
  await expect(cara.getByText(itemKey)).toHaveCount(0);
  await expect(bell(cara)).toHaveAccessibleName("Notifications");
});

test("a person chooses their emails (11.3, D20)", async () => {
  await cara.goto("/account");
  await cara.getByRole("link", { name: "Notification settings" }).click();
  await expect(cara).toHaveURL("/account/notifications");
  const fields = cara.getByLabel("Other fields of an item I watch change");
  const mentions = cara.getByLabel("Someone mentions me");
  await expect(fields).not.toBeChecked();
  await expect(mentions).toBeChecked();
  await fields.check();
  await mentions.uncheck();
  await cara.getByRole("button", { name: "Save" }).click();
  await expect(cara.getByText("Saved.")).toBeVisible(SAVED);
  await cara.reload();
  await expect(cara.getByLabel("Other fields of an item I watch change")).toBeChecked();
  await expect(cara.getByLabel("Someone mentions me")).not.toBeChecked();
  await expectAccessible(cara, "notification settings");
});

test("an organization admin sets the time zone for due date reminders (C2, D12)", async () => {
  await admin.goto("/admin/settings");
  await admin.getByLabel("Time zone").selectOption("Europe/Berlin");
  await admin.getByRole("button", { name: "Save" }).click();
  await expect(admin.getByText("Saved.")).toBeVisible(SAVED);
  await admin.reload();
  await expect(admin.getByLabel("Time zone")).toHaveValue("Europe/Berlin");
  await expectAccessible(admin, "organization settings");
});

for (const mode of ["light", "dark"] as const) {
  test(`notification screens pass the accessibility check, ${mode} mode`, async () => {
    await cara.emulateMedia({ colorScheme: mode, reducedMotion: "reduce" });
    await cara.goto("/notifications?show=all");
    await expectAccessible(cara, `notifications, ${mode}`);
    await cara.goto("/account/notifications");
    await expectAccessible(cara, `notification settings, ${mode}`);
    await ben.emulateMedia({ colorScheme: mode, reducedMotion: "reduce" });
    await ben.goto(itemUrl);
    await expect(watching(ben)).toBeVisible();
    await expectAccessible(ben, `item watching, ${mode}`);
    await cara.emulateMedia({ colorScheme: "light" });
    await ben.emulateMedia({ colorScheme: "light" });
  });
}

test("on a phone, the notification screens reflow at 320 px", async ({ browser }) => {
  const phone = await signIn(browser, FIRST, { width: 320, height: 700 });
  for (const url of ["/notifications?show=all", "/account/notifications", itemUrl]) {
    await phone.goto(url);
    await expect(phone.getByRole("heading", { level: 1 })).toBeVisible();
    expect(await phone.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    await expectAccessible(phone, `${url} at 320 px`);
  }
});
