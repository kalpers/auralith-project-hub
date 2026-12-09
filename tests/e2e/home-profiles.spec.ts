import { execFileSync } from "node:child_process";

import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type Page } from "@playwright/test";

import { testWebProcessEnv } from "../../src/config/tooling-env";
import { PNG } from "../helpers/sample-files";

// Home and profiles (area 15, Phase 17). A helper script makes the items through the real commands.

const PASSWORD = "correct horse battery";
const ADMIN = "ada.home@example.com";
const FIRST = "ben.home@example.com";
const SECOND = "cara.home@example.com";
const KEY = "HOME";
const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const SAVED = { timeout: 10_000 };
/** The first visit to a screen on a cold `next dev` compiles it. */
const COLD = { timeout: 60_000 };

test.describe.configure({ mode: "serial", retries: 0 });

let ada: Page;
let ben: Page;
let cara: Page;
let benProfile = "";
let adaProfile = "";

async function signIn(browser: Browser, email: string) {
  const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
  // A cold `next dev` compiles Home on the first visit, which takes longer than a retry; wait for it.
  await expect(async () => {
    await page.goto("/sign-in");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(PASSWORD);
    await page.getByRole("button", { name: "Sign in" }).click({ timeout: 10_000 });
    await expect(page.getByRole("heading", { level: 1, name: /^Welcome, / })).toBeVisible({ timeout: 60_000 });
  }).toPass({ timeout: 120_000 });
  return page;
}

async function expectAccessible(page: Page, label: string) {
  // Buttons fade between colors; wait for a mode or size change to settle so axe reads final colors.
  await page.waitForTimeout(500);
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
const section = (page: Page, name: string) => page.locator("section", { has: page.getByRole("heading", { level: 2, name }) });
const hasPhoto = (page: Page, scope = page.locator("body")) => scope.locator('img[src^="/api/people/"]');

test.beforeAll(async ({ browser }) => {
  test.setTimeout(300_000);
  run("tests/helpers/item-accounts.ts", ADMIN, FIRST, SECOND, PASSWORD, KEY, "Home Desk", "scrum", "org-admin");
  run("tests/helpers/home-fixtures.ts", KEY, ADMIN, FIRST);
  ada = await signIn(browser, ADMIN);
  ben = await signIn(browser, FIRST);
  cara = await signIn(browser, SECOND);
});

test("Home lists what is assigned and what was opened, and the projects (15.1)", async () => {
  test.setTimeout(240_000);
  await ben.goto("/");
  await expect(heading(ben)).toHaveText("Welcome, Ben Bauer");
  await expect(section(ben, "Assigned to me").getByRole("link", { name: `${KEY}-1` })).toBeVisible();
  await expect(section(ben, "Recently viewed")).toContainText("Items you open appear here.");

  await section(ben, "Assigned to me").getByRole("link", { name: `${KEY}-1` }).click();
  await expect(ben).toHaveURL(new RegExp(`/items/${KEY}-1$`), COLD);
  await ben.goto("/");
  await expect(section(ben, "Recently viewed").getByRole("link", { name: `${KEY}-1` })).toBeVisible(SAVED);

  const projects = section(ben, "My projects");
  await expect(projects.getByRole("link", { name: "Field work" })).toBeVisible();
  await expect(projects.getByRole("link", { name: "Board" })).toBeVisible();
  await expect(projects.getByRole("link", { name: "Backlog" })).toBeVisible();
  await expect(ben.getByTestId("home-updated")).toContainText("Updated");
  await ben.getByRole("button", { name: "Refresh" }).click();
  await expectAccessibleEverywhere(ben, "home");
});

test("Home leaves out the restricted bug for a reader and shows it to the person let in (C3)", async () => {
  await ada.goto("/");
  await expect(section(ada, "Assigned to me")).toContainText("Restricted harbour bug");
  await expect(section(ada, "Reported by me")).toContainText("Restricted harbour bug");
  for (const page of [ben, cara]) {
    await page.goto("/");
    await expect(section(page, "Assigned to me")).toBeVisible();
    await expect(page.getByText("Restricted harbour bug")).toHaveCount(0);
  }
  // Cara has no work of her own, which Home says in one line.
  await expect(section(cara, "Assigned to me")).toContainText("Nothing unresolved is assigned to you.");
});

test("a person sets a title and a photo, and they show on the profile, the top bar and an item (D13 to D15)", async () => {
  test.setTimeout(180_000);
  await ben.goto("/account");
  await ben.getByLabel("Title (optional)").fill("  Net   mender ");
  await ben.getByRole("button", { name: "Save title" }).click();
  await expect(ben.getByText("Title saved.")).toBeVisible(SAVED);

  await ben.getByLabel("Add a photo").setInputFiles({ name: "me.png", mimeType: "image/png", buffer: PNG });
  await expect(ben.getByText("Photo saved.")).toBeVisible(SAVED);
  await expect(ben.getByLabel("Replace photo")).toBeVisible(SAVED);
  await expectAccessibleEverywhere(ben, "account profile section");

  await ben.getByRole("link", { name: "View your profile" }).click();
  await expect(heading(ben)).toContainText("Ben Bauer", COLD);
  await expect(ben.getByTestId("profile-title")).toHaveText("Net mender");
  benProfile = ben.url();
  await expect(hasPhoto(ben, ben.locator("main"))).toHaveCount(1);
  // The button and the menu it opens each show it.
  await expect(hasPhoto(ben, ben.locator("header"))).toHaveCount(2);
  // The photo really loads: authorized, with the protective headers.
  const photo = await ben.request.get(await hasPhoto(ben, ben.locator("main")).getAttribute("src") as string);
  expect(photo.status()).toBe(200);
  expect(photo.headers()["content-type"]).toBe("image/png");
  expect(photo.headers()["x-content-type-options"]).toBe("nosniff");
  expect(photo.headers()["cache-control"]).toBe("private, no-cache");
  await expect(ben.locator("main").getByText("ben.home@example.com")).toHaveCount(0);
  await expectAccessibleEverywhere(ben, "profile");

  await ben.goto(`/items/${KEY}-1`);
  await expect(ben.getByRole("link", { name: "Ben Bauer" }).first()).toHaveAttribute("href", benProfile.replace(/^.*\/people/, "/people"));
  await expect(hasPhoto(ben, ben.locator("main"))).not.toHaveCount(0);
});

test("a photo that isn't a PNG, JPEG or WebP is refused", async () => {
  await cara.goto("/account");
  await cara.getByLabel("Add a photo").setInputFiles({ name: "x.png", mimeType: "image/png", buffer: Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>") });
  await expect(cara.getByText("Use a PNG, JPEG or WebP image.")).toBeVisible(SAVED);
  await expect(hasPhoto(cara, cara.locator("header"))).toHaveCount(0);
});

test("another person sees the profile with only the work they can view (15.2, D12)", async () => {
  await cara.goto(benProfile);
  await expect(heading(cara)).toContainText("Ben Bauer");
  await expect(cara.getByTestId("profile-title")).toHaveText("Net mender");
  await expect(section(cara, "Recent work you can see")).toContainText(`${KEY}-1`);
  await expect(cara.getByText("Restricted harbour bug")).toHaveCount(0);
  await expect(hasPhoto(cara, cara.locator("main"))).toHaveCount(1);

  await ada.goto("/");
  await ada.getByRole("button", { name: /Your account, / }).click();
  await ada.getByRole("link", { name: "My profile" }).click();
  await expect(ada).toHaveURL(/\/people\/[0-9a-f-]{36}$/, COLD);
  await expect(heading(ada)).toContainText("Ada Achebe");
  adaProfile = ada.url();
  await expect(section(ada, "Recent work you can see")).toContainText("Restricted harbour bug");
  await cara.goto(adaProfile);
  // Ada reported the open task too, which Cara can view; the restricted bug she can't.
  await expect(section(cara, "Recent work you can see")).toContainText(`${KEY}-1`);
  await expect(cara.getByText("Restricted harbour bug")).toHaveCount(0);
});

test("a missing or malformed profile address is not found", async () => {
  await cara.goto("/people/not-a-person");
  await expect(cara.getByText(/could not be found|not found|no access/i).first()).toBeVisible(COLD);
  await cara.goto("/people/00000000-0000-4000-8000-000000000000");
  await expect(cara.getByText(/could not be found|not found|no access/i).first()).toBeVisible();
});

test("an organization admin removes an unsuitable photo and title, and nobody else can (D14)", async () => {
  await cara.goto(benProfile);
  await expect(cara.getByRole("button", { name: "Remove photo" })).toHaveCount(0);

  await ada.goto(benProfile);
  await expect(section(ada, "Moderation")).toBeVisible();
  await expectAccessibleEverywhere(ada, "profile moderation");
  // The form goes with what it removed, so the result is read from the page itself.
  await ada.getByRole("button", { name: "Remove photo" }).click();
  await expect(hasPhoto(ada, ada.locator("main"))).toHaveCount(0, SAVED);
  await ada.getByRole("button", { name: "Remove title" }).click();
  await expect(ada.getByTestId("profile-title")).toHaveCount(0, SAVED);

  await ben.goto("/account");
  await expect(ben.getByLabel("Add a photo")).toBeVisible();
  await expect(ben.getByLabel("Title (optional)")).toHaveValue("");
});
