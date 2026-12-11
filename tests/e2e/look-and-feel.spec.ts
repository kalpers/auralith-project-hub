import { execFileSync } from "node:child_process";
import { globSync, mkdirSync } from "node:fs";
import path from "node:path";

import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type Page } from "@playwright/test";

import { screenshotFolder, testWebProcessEnv } from "../../src/config/tooling-env";

const PASSWORD = "correct horse battery";
const ADMIN_EMAIL = "lena.look@example.com";
const USER_EMAIL = "pat.look@example.com";
const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

// Tests share one database and build on each other.
test.describe.configure({ mode: "serial", retries: 0 });

let person: Page;
let signedOut: Page;
let ids: {
  adminId: string;
  userId: string;
  sbuId: string;
  groupId: string;
  projectKey: string;
  filterId: string;
  bulkJobId: string;
  importRunId: string;
  itemId: string;
  versionId: string;
  dashboardId: string;
};

async function signIn(browser: Browser, email: string) {
  const page = await (await browser.newContext()).newPage();
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { level: 1, name: /^Welcome, / })).toBeVisible();
  return page;
}

/** Every screen, with the address the test opens. The check below fails if one is missing (D14). */
function screens(): Record<string, string> {
  return {
    "/": "/",
    "/account": "/account",
    "/account/notifications": "/account/notifications",
    "/admin/archived-projects": "/admin/archived-projects",
    "/admin/audit": "/admin/audit",
    "/admin/fields": "/admin/fields",
    "/admin/github": "/admin/github",
    "/admin/groups": "/admin/groups",
    "/admin/item-types": "/admin/item-types",
    "/admin/link-types": "/admin/link-types",
    "/admin/priorities": "/admin/priorities",
    "/admin/resolutions": "/admin/resolutions",
    "/admin/settings": "/admin/settings",
    "/admin/users": "/admin/users",
    "/admin/users/[userId]": `/admin/users/${ids.userId}`,
    "/bulk/[id]": `/bulk/${ids.bulkJobId}`,
    "/bulk/new": `/bulk/new?ids=${ids.itemId}`,
    "/dashboards": "/dashboards",
    "/dashboards/[id]": `/dashboards/${ids.dashboardId}`,
    "/filters": "/filters",
    "/filters/[id]": `/filters/${ids.filterId}`,
    "/groups/[groupId]": `/groups/${ids.groupId}`,
    "/invitation": "/invitation",
    "/items/[key]": `/items/${ids.projectKey}-1`,
    "/items/[key]/clone": `/items/${ids.projectKey}-1/clone`,
    "/items/[key]/move": `/items/${ids.projectKey}-1/move`,
    "/notifications": "/notifications",
    "/people/[userId]": `/people/${ids.userId}`,
    "/projects": "/projects",
    "/projects/[key]": `/projects/${ids.projectKey}`,
    "/projects/[key]/backlog": `/projects/${ids.projectKey}/backlog`,
    "/projects/[key]/board": `/projects/${ids.projectKey}/board`,
    "/projects/[key]/items": `/projects/${ids.projectKey}/items`,
    "/projects/[key]/items/new": `/projects/${ids.projectKey}/items/new`,
    "/projects/[key]/components": `/projects/${ids.projectKey}/components`,
    "/projects/[key]/releases": `/projects/${ids.projectKey}/releases`,
    "/projects/[key]/releases/[versionId]": `/projects/${ids.projectKey}/releases/${ids.versionId}`,
    "/projects/[key]/reports": `/projects/${ids.projectKey}/reports`,
    "/projects/[key]/reports/[report]": `/projects/${ids.projectKey}/reports/cumulative-flow`,
    "/projects/[key]/settings": `/projects/${ids.projectKey}/settings`,
    "/projects/[key]/import": `/projects/${ids.projectKey}/import`,
    "/projects/[key]/import/[runId]": `/projects/${ids.projectKey}/import/${ids.importRunId}`,
    "/projects/[key]/settings/board": `/projects/${ids.projectKey}/settings/board`,
    "/projects/[key]/settings/development": `/projects/${ids.projectKey}/settings/development`,
    "/projects/[key]/settings/fields": `/projects/${ids.projectKey}/settings/fields`,
    "/projects/[key]/settings/item-types": `/projects/${ids.projectKey}/settings/item-types`,
    "/projects/[key]/settings/lifecycle": `/projects/${ids.projectKey}/settings/lifecycle`,
    "/projects/[key]/settings/requests": `/projects/${ids.projectKey}/settings/requests`,
    "/projects/[key]/settings/restricted": `/projects/${ids.projectKey}/settings/restricted`,
    "/projects/[key]/timeline": `/projects/${ids.projectKey}/timeline`,
    "/projects/[key]/trash": `/projects/${ids.projectKey}/trash`,
    "/projects/[key]/workflow": `/projects/${ids.projectKey}/workflow`,
    "/reset": "/reset",
    "/reset/complete": "/reset/complete",
    "/sbus": "/sbus",
    "/search": `/search?q=${encodeURIComponent(`project = ${ids.projectKey} order by key`)}`,
    "/sbus/[sbuId]": `/sbus/${ids.sbuId}`,
    "/sbus/[sbuId]/audit": `/sbus/${ids.sbuId}/audit`,
    "/sbus/[sbuId]/people/[userId]": `/sbus/${ids.sbuId}/people/${ids.userId}`,
    "/sign-in": "/sign-in",
    "/two-step-setup": "/two-step-setup",
  };
}

const PUBLIC = new Set(["/invitation", "/reset", "/reset/complete", "/sign-in"]);

/** Axe finds no WCAG 2.2 A or AA problem (D13, D14). */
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
        .map((node) => `${node.target.join(" ")} ${node.failureSummary?.replace(/\s+/g, " ") ?? ""}`)
        .join(" | ")}`,
  );
}

async function expectAccessible(page: Page, label: string) {
  expect.soft(await accessibilityProblems(page, label)).toEqual([]);
}

/** Screenshots for the completion report (D16), only when SCREENSHOT_DIR is set. */
async function snap(page: Page, name: string, mode: "light" | "dark") {
  const folder = screenshotFolder();
  if (!folder) return;
  mkdirSync(folder, { recursive: true });
  await page.screenshot({ path: path.join(folder, `${name}-${mode}.png`), fullPage: true });
}

test.beforeAll(async ({ browser }) => {
  const output = execFileSync(
    process.execPath,
    ["node_modules/tsx/dist/cli.mjs", "tests/helpers/look-accounts.ts", ADMIN_EMAIL, USER_EMAIL, PASSWORD],
    { env: testWebProcessEnv("dev"), encoding: "utf8" },
  );
  ids = JSON.parse(output.trim().split("\n").at(-1)!);
  person = await signIn(browser, ADMIN_EMAIL);
  signedOut = await (await browser.newContext()).newPage();
});

test("every screen is in the accessibility check", () => {
  const routes = globSync("src/app/**/page.tsx").map(
    (file) =>
      file.replaceAll("\\", "/").replace(/^src\/app/, "").replace(/\/page\.tsx$/, "") || "/",
  );
  expect(Object.keys(screens()).sort()).toEqual(routes.sort());
});

for (const mode of ["light", "dark"] as const) {
  test(`every screen passes the accessibility check in ${mode} mode`, async () => {
    test.setTimeout(180_000);
    for (const [route, url] of Object.entries(screens())) {
      const page = PUBLIC.has(route) ? signedOut : person;
      await page.emulateMedia({ colorScheme: mode, reducedMotion: "reduce" });
      await page.goto(url);
      await expect(page.locator("h1")).toHaveCount(1);
      await expect(page.locator("h1")).toBeVisible();
      await expectAccessible(page, `${route} (${mode})`);
      await snap(page, route.replace(/^\//, "").replace(/[[\]/]+/g, "_") || "home", mode);
    }
    // An item address that shows nothing, with Request access (Phase 5 D25).
    await person.goto(`/items/${ids.projectKey}-999`);
    await expect(person.getByRole("heading", { level: 1, name: "Item not found" })).toBeVisible();
    await expectAccessible(person, `item not found (${mode})`);
    await snap(person, "item-not-found", mode);
    // The description editor open, with its toolbar.
    await person.goto(`/items/${ids.projectKey}-1`);
    await person.getByRole("button", { name: "Edit description" }).click();
    await expect(person.getByRole("region", { name: "Description" }).getByRole("toolbar", { name: "Formatting" })).toBeVisible();
    await expectAccessible(person, `description editor (${mode})`);
    await snap(person, "item-editor", mode);
    // The status menu open, and the resolution choice for a move into Done (Phase 6 D18).
    await person.goto(`/items/${ids.projectKey}-1`);
    await person.getByRole("button", { name: /^Status: .*Change status$/ }).click();
    await expect(person.getByRole("button", { name: /^Move to Done/ })).toBeVisible();
    await expectAccessible(person, `status menu (${mode})`);
    await snap(person, "item-status-menu", mode);
    await person.getByRole("button", { name: /^Move to Done/ }).click();
    await expect(person.getByLabel("Resolution for Done")).toBeVisible();
    await expectAccessible(person, `resolution choice (${mode})`);
    await person.getByRole("button", { name: "Cancel" }).click();
    // Quick find open, with results (Phase 14 D24).
    await person.goto("/");
    await person.getByRole("banner").getByRole("button", { name: "Search" }).click();
    const find = person.getByRole("combobox", { name: "Find items, projects and filters" });
    await find.fill("Survey");
    await expect(person.getByRole("listbox", { name: "Results" }).getByRole("option").first()).toBeVisible();
    await expectAccessible(person, `quick find (${mode})`);
    await snap(person, "quick-find", mode);
    await person.keyboard.press("Escape");
    // The person menu open, with its appearance choice and administration links.
    await person.goto("/admin/users");
    await person.getByRole("button", { name: /^Your account, / }).click();
    await expect(person.getByRole("button", { name: "Sign out" })).toBeVisible();
    await expectAccessible(person, `person menu (${mode})`);
    await snap(person, "person-menu", mode);
  });
}

test("the check catches an icon button without a name", async () => {
  await person.goto("/account");
  // Submit buttons turn on once the page has hydrated, which would otherwise remove the button.
  await expect(person.getByRole("button", { name: "Save name" })).toBeEnabled();
  await person.evaluate(() => {
    const button = document.createElement("button");
    button.className = "h-9 w-9";
    button.innerHTML = '<svg aria-hidden="true" width="16" height="16"></svg>';
    document.querySelector("main")!.append(button);
  });
  const problems = await accessibilityProblems(person, "broken on purpose");
  expect(problems.join("\n")).toContain("button-name");
});

test("the skip link and person menu work from the keyboard", async () => {
  await person.goto("/account");
  await person.keyboard.press("Tab");
  const skip = person.getByRole("link", { name: "Skip to content" });
  await expect(skip).toBeFocused();
  await person.keyboard.press("Enter");
  await expect(person.locator("#main")).toBeFocused();

  const menu = person.getByRole("button", { name: "Your account, Lena Lambert" });
  await menu.focus();
  await person.keyboard.press("Enter");
  await expect(menu).toHaveAttribute("aria-expanded", "true");
  await person.keyboard.press("Tab");
  await expect(person.getByRole("link", { name: "My account" })).toBeFocused();
  await person.keyboard.press("Escape");
  await expect(menu).toHaveAttribute("aria-expanded", "false");
  await expect(menu).toBeFocused();
  await expect(person.getByRole("link", { name: "My account" })).toBeHidden();
});

test("the chosen appearance is kept on the account, and the sidebar can be hidden", async ({
  browser,
}) => {
  await person.emulateMedia({ colorScheme: "light" });
  await person.goto("/");
  await expect(person.locator("html")).toHaveAttribute("data-theme", "system");
  await person.getByRole("button", { name: /^Your account, / }).click();
  await person.getByRole("button", { name: "Dark" }).click();
  await expect(person.locator("html")).toHaveAttribute("data-theme", "dark");
  await person.reload();
  await expect(person.locator("html")).toHaveAttribute("data-theme", "dark");
  // Dark even though the device asks for light.
  await expect(person.locator("body")).toHaveCSS("background-color", "rgb(21, 24, 23)");

  // Another browser signed in as the same person gets it too; someone else doesn't.
  const other = await signIn(browser, ADMIN_EMAIL);
  await expect(other.locator("html")).toHaveAttribute("data-theme", "dark");
  await other.context().close();
  const someoneElse = await signIn(browser, USER_EMAIL);
  await expect(someoneElse.locator("html")).toHaveAttribute("data-theme", "system");
  await someoneElse.context().close();
  await signedOut.goto("/sign-in");
  await expect(signedOut.locator("html")).toHaveAttribute("data-theme", "system");

  await person.goto("/account");
  await person
    .getByRole("group", { name: "Appearance" })
    .getByRole("button", { name: "Same as device" })
    .click();
  await expect(person.locator("html")).toHaveAttribute("data-theme", "system");
  await person.reload();
  await expect(person.locator("html")).toHaveAttribute("data-theme", "system");

  await person.goto("/admin/users");
  const admin = person.getByRole("navigation", { name: "Administration" });
  await expect(admin.getByRole("link", { name: "Users" })).toHaveAttribute("aria-current", "page");
  await person.getByRole("button", { name: "Hide sidebar" }).click();
  await expect(admin).toBeHidden();
  await person.reload();
  await expect(admin).toBeHidden();
  await person.getByRole("button", { name: "Show sidebar" }).click();
  await expect(admin).toBeVisible();
  await person.reload();
  await expect(admin).toBeVisible();
});

test("on a phone, screens reflow from 320 px and the sidebar is a drawer (D12)", async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const context = await browser.newContext({
    viewport: { width: 320, height: 640 },
    hasTouch: true,
    isMobile: true,
  });
  await context.addCookies(await person.context().cookies());
  const phone = await context.newPage();

  for (const url of [
    "/",
    "/account",
    "/account/notifications",
    "/notifications",
    "/admin/users",
    `/admin/users/${ids.userId}`,
    "/admin/settings",
    "/two-step-setup",
    "/projects",
    `/projects/${ids.projectKey}`,
    `/projects/${ids.projectKey}/settings`,
    `/projects/${ids.projectKey}/items`,
    `/projects/${ids.projectKey}/items/new`,
    `/items/${ids.projectKey}-1`,
    `/items/${ids.projectKey}-999`,
    `/projects/${ids.projectKey}/settings/restricted`,
    `/projects/${ids.projectKey}/settings/requests`,
    `/projects/${ids.projectKey}/workflow`,
    `/projects/${ids.projectKey}/backlog`,
    `/projects/${ids.projectKey}/board`,
    `/projects/${ids.projectKey}/settings/board`,
    `/projects/${ids.projectKey}/settings/fields`,
    `/projects/${ids.projectKey}/timeline`,
    `/projects/${ids.projectKey}/releases`,
    `/projects/${ids.projectKey}/releases/${ids.versionId}`,
    `/projects/${ids.projectKey}/components`,
    `/projects/${ids.projectKey}/reports`,
    `/projects/${ids.projectKey}/reports/created-resolved`,
    "/dashboards",
    `/dashboards/${ids.dashboardId}`,
    `/dashboards/${ids.dashboardId}?edit=1`,
    "/admin/item-types",
    "/admin/fields",
    `/search?q=${encodeURIComponent(`project = ${ids.projectKey}`)}`,
    "/filters",
    `/filters/${ids.filterId}`,
    `/bulk/new?ids=${ids.itemId}`,
    `/bulk/${ids.bulkJobId}`,
    `/sbus/${ids.sbuId}`,
    `/groups/${ids.groupId}`,
    `/people/${ids.userId}`,
    "/admin/archived-projects",
    `/items/${ids.projectKey}-1/clone`,
    `/items/${ids.projectKey}-1/move`,
    `/projects/${ids.projectKey}/settings/lifecycle`,
    `/projects/${ids.projectKey}/trash`,
    `/projects/${ids.projectKey}/import`,
    `/projects/${ids.projectKey}/import/${ids.importRunId}`,
  ]) {
    await phone.goto(url);
    await expect(phone.locator("h1")).toBeVisible();
    // Nothing is wider than the screen, apart from tables that scroll in their own box.
    expect(await phone.evaluate(() => document.documentElement.scrollWidth), url).toBeLessThanOrEqual(320);
    await expectAccessible(phone, `${url} on a phone`);
  }
  await snap(phone, "phone-users", "light");

  await phone.goto("/admin/users");
  const admin = phone.getByRole("navigation", { name: "Administration" });
  await expect(admin).toBeHidden();
  const opener = phone.getByRole("button", { name: /open administration menu/ });
  await opener.click();
  await expect(admin.getByRole("link", { name: "Organization settings" })).toBeVisible();
  await expect(phone.getByRole("button", { name: "Close administration menu" })).toBeFocused();
  await expectAccessible(phone, "drawer on a phone");
  await snap(phone, "phone-drawer", "light");
  await phone.keyboard.press("Escape");
  await expect(admin).toBeHidden();
  await expect(opener).toBeFocused();

  await opener.click();
  await admin.getByRole("link", { name: "Organization settings" }).click();
  await expect(phone.getByRole("heading", { level: 1, name: "Organization settings" })).toBeVisible();
  await expect(admin).toBeHidden();

  // A project's sidebar is a drawer too.
  await phone.goto(`/projects/${ids.projectKey}`);
  const projectNav = phone.getByRole("navigation", { name: "Project" });
  await expect(projectNav).toBeHidden();
  await phone.getByRole("button", { name: /open project menu/ }).click();
  await expect(projectNav.getByRole("link", { name: "Settings" })).toBeVisible();
  await expectAccessible(phone, "project drawer on a phone");
  await phone.keyboard.press("Escape");
  await context.close();

  // The screens before sign-in.
  const narrow = await (await browser.newContext({ viewport: { width: 320, height: 640 } })).newPage();
  for (const url of ["/sign-in", "/reset", "/invitation"]) {
    await narrow.goto(url);
    expect(await narrow.evaluate(() => document.documentElement.scrollWidth), url).toBeLessThanOrEqual(320);
  }
  await snap(narrow, "phone-sign-in", "light");
  await narrow.context().close();
});
