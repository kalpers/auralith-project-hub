import { execFileSync } from "node:child_process";

import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type Page } from "@playwright/test";

import { testWebProcessEnv } from "../../src/config/tooling-env";

// Cloning, moving, archiving, the trash and deleting a project (areas 1.6, 1.7, 2.7, 2.8, 2.10, Phase 18).
// A helper script makes the accounts and the first items through the real commands.

const PASSWORD = "correct horse battery";
const ADMIN = "ada.life@example.com";
const MEMBER = "ben.life@example.com";
const ORG_ADMIN = "olu.life@example.com";
const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const SAVED = { timeout: 10_000 };
/** The first visit to a screen on a cold `next dev` compiles it. */
const COLD = { timeout: 60_000 };

test.describe.configure({ mode: "serial", retries: 0 });

let ada: Page;
let olu: Page;

async function signIn(browser: Browser, email: string) {
  const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
  // A cold `next dev` compiles Home on the first visit, which takes longer than a retry; wait for it.
  await expect(async () => {
    await page.goto("/sign-in");
    // The first visit compiles the page; the button is enabled once it has loaded.
    await expect(page.getByRole("button", { name: "Sign in" })).toBeEnabled({ timeout: 90_000 });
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

test.beforeAll(async ({ browser }) => {
  test.setTimeout(300_000);
  run("tests/helpers/lifecycle-accounts.ts", ADMIN, MEMBER, ORG_ADMIN, PASSWORD);
  ada = await signIn(browser, ADMIN);
  olu = await signIn(browser, ORG_ADMIN);
});

test("cloning copies an item and its subtasks under a new key (2.7)", async () => {
  test.setTimeout(240_000);
  await ada.goto("/items/LIFA-1/clone", COLD);
  await expect(heading(ada)).toHaveText("Clone LIFA-1");
  await expectAccessibleEverywhere(ada, "clone");
  await ada.getByLabel("Summary").fill("Mend the net again");
  await ada.getByRole("button", { name: "Create the copy" }).click();
  await expect(ada).toHaveURL(/\/items\/LIFA-4$/, COLD);
  await expect(heading(ada)).toContainText("Mend the net again");
  await expect(ada.getByText("Cut the twine")).toBeVisible();
  await expect(ada.getByText("Knot the corners")).toBeVisible();
});

test("moving an item to another SBU's project lists what it gives up, and the old key still leads to it (2.8, 1.7)", async () => {
  test.setTimeout(240_000);
  await ada.goto("/items/LIFA-1/move", COLD);
  await expectAccessibleEverywhere(ada, "move");
  await ada.goto("/items/LIFA-1/move?to=LIFB", COLD);
  await expect(ada.getByRole("list", { name: "What changes" })).toContainText("Ben Bauer");
  await expect(ada.getByText("Its 2 subtasks move with it.")).toBeVisible();
  await expectAccessibleEverywhere(ada, "move preview");
  await ada.getByRole("button", { name: "Move the item" }).click();
  await expect(ada).toHaveURL(/\/items\/LIFB-1$/, COLD);
  await expect(heading(ada)).toContainText("Mend the net");

  await ada.goto("/items/LIFA-1");
  await expect(ada).toHaveURL(/\/items\/LIFB-1$/, COLD);
});

test("a deleted item waits in the trash and can be restored (2.10)", async () => {
  test.setTimeout(240_000);
  await ada.goto("/items/LIFA-4");
  await ada.getByText("Delete this item").click();
  await ada.getByLabel("Item key").fill("LIFA-4");
  await ada.getByRole("button", { name: "Delete item" }).click();
  await expect(ada).toHaveURL(/\/projects\/LIFA\/items$/, COLD);

  await ada.goto("/items/LIFA-4");
  await expect(ada.getByText("Mend the net again")).toHaveCount(0);

  await ada.goto("/projects/LIFA/trash", COLD);
  await expect(heading(ada)).toContainText("Trash");
  await expect(ada.getByRole("list", { name: "Deleted items" })).toContainText("LIFA-4");
  await expect(ada.getByRole("list", { name: "Deleted items" })).toContainText("days left");
  await expectAccessibleEverywhere(ada, "trash");
  await ada.getByRole("button", { name: "Restore" }).first().click();
  await expect(ada.getByText("The trash is empty.")).toBeVisible(SAVED);

  await ada.goto("/items/LIFA-4");
  await expect(heading(ada)).toContainText("Mend the net again");
});

test("an archived project is read only and gone from pickers; its settings explain it (1.6)", async () => {
  test.setTimeout(240_000);
  await ada.goto("/projects/LIFB/settings/lifecycle", COLD);
  await expect(heading(ada)).toContainText("Settings");
  await expectAccessibleEverywhere(ada, "project lifecycle settings");
  await ada.getByRole("button", { name: "Archive the project" }).click();
  await expect(ada.getByText("The project is archived.")).toBeVisible(SAVED);

  await ada.goto("/items/LIFB-1");
  await expect(ada.getByText("This project is archived, so this item is read only.")).toBeVisible();
  await expect(ada.getByRole("link", { name: "Clone" })).toHaveCount(0);

  await ada.goto("/items/LIFA-4/move");
  await expect(ada.getByRole("option", { name: /^LIFB/ })).toHaveCount(0);
});

test("an organization admin deletes the archived project and never sees its items (D5)", async () => {
  test.setTimeout(240_000);
  const response = await olu.goto("/items/LIFB-1", COLD);
  expect(response?.status()).toBe(404);
  await olu.goto("/projects/LIFB/items");
  await expect(olu.getByText("Mend the net")).toHaveCount(0);

  await olu.goto("/admin/archived-projects", COLD);
  await expect(heading(olu)).toHaveText("Archived projects");
  const archived = olu.getByRole("list", { name: "Archived projects" });
  await expect(archived).toContainText("LIFB");
  await expect(archived).toContainText("3 items");
  await expect(archived).not.toContainText("Mend the net");
  await expectAccessibleEverywhere(olu, "archived projects");
  await olu.getByLabel("Type LIFB to confirm").fill("LIFB");
  await olu.getByRole("button", { name: "Delete permanently" }).click();
  // The job may finish before the page is drawn again, so the notice is not waited for.
  await expect(async () => {
    await olu.reload();
    await expect(olu.getByText("No project is archived.")).toBeVisible({ timeout: 5_000 });
  }).toPass({ timeout: 120_000 });
});
