import { execFileSync } from "node:child_process";

import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type Page } from "@playwright/test";

import { testWebProcessEnv } from "../../src/config/tooling-env";

const PASSWORD = "correct horse battery";
const ADMIN = "ada.fields@example.com";
const FIRST = "ben.fields@example.com";
const SECOND = "cara.fields@example.com";
const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
/** Live changes reach another browser within this (Phase 5 Tests, Phase 10 D19). */
const LIVE = { timeout: 2_000 };

// Tests share one database and build on each other.
test.describe.configure({ mode: "serial", retries: 0 });

let admin: Page;
let first: Page;
let second: Page;
let ids: { projectKey: string; sbuId: string };
let otherKey: string;
const key = (n: number) => `${ids.projectKey}-${n}`;

async function signIn(browser: Browser, email: string, viewport = { width: 1400, height: 900 }) {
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
    results.violations.map((violation) => `${label}: ${violation.id} (${violation.help})`),
  ).toEqual([]);
}

const details = (page: Page) => page.getByRole("complementary", { name: "Details" });
const areaOf = (page: Page) => details(page).getByLabel("Area", { exact: true });

function accounts(admin: string, first: string, second: string, projectKey: string, sbu: string, extra: string[]) {
  const output = execFileSync(
    process.execPath,
    ["node_modules/tsx/dist/cli.mjs", "tests/helpers/item-accounts.ts", admin, first, second, PASSWORD, projectKey, sbu, "kanban", ...extra],
    { env: testWebProcessEnv("dev"), encoding: "utf8" },
  );
  return JSON.parse(output.trim().split("\n").at(-1)!) as { projectKey: string; sbuId: string };
}

test.beforeAll(async ({ browser }) => {
  ids = accounts(ADMIN, FIRST, SECOND, "CFD", "Field Desk", ["org-admin"]);
  // A project in another SBU, where the organization admin has no role.
  otherKey = accounts("dan.fields@example.com", "eve.fields@example.com", "fay.fields@example.com", "CFX", "Other Desk", [])
    .projectKey;
  admin = await signIn(browser, ADMIN);
  first = await signIn(browser, FIRST);
  second = await signIn(browser, SECOND);
});

test("an organization admin creates a choice field with options and a people field (7.1, 7.2, C2)", async () => {
  await admin.goto("/admin/fields");
  await expect(admin.getByText("No custom fields yet.")).toBeVisible();
  const add = async (name: string, type: string, options = "", help = "") => {
    await admin.getByLabel("Name", { exact: true }).fill(name);
    await admin.getByRole("combobox", { name: "Type", exact: true }).selectOption({ label: type });
    await admin.getByLabel("Help text (optional)").fill(help);
    await admin.getByLabel("Options (for single and multiple choice)").fill(options);
    await admin.getByRole("button", { name: "Add field" }).click();
    await expect(admin.getByRole("listitem", { name: `Custom field: ${name}` })).toBeVisible();
  };
  await add("Area", "Single choice", "Checkout\nSearch\nAccounts", "Which part of the shop");
  await add("Reviewers", "People", "", "Who checks the fix");
  const area = admin.getByRole("listitem", { name: "Custom field: Area" });
  await expect(area).toContainText("Single choice");
  await expect(area).toContainText("No projects use it");
  await expectAccessible(admin, "custom fields");
});

test("a project admin puts them on Bugs in order, makes one required and shows one on cards (7.2 to 7.4)", async () => {
  await admin.goto(`/projects/${ids.projectKey}/settings/fields`);
  await admin.getByLabel("Item type").selectOption({ label: "Bug (0 fields)" });
  for (const label of ["Reviewers (People)", "Area (Single choice)"]) {
    await admin.getByLabel("Add a field").selectOption({ label });
    await admin.getByRole("button", { name: "Add", exact: true }).click();
  }
  await admin.getByRole("button", { name: "Move Area up" }).click();
  await admin.getByRole("checkbox", { name: "Required (Area)" }).check();
  await expect(admin.getByTestId("type-field")).toHaveText([/Area/, /Reviewers/]);
  await expectAccessible(admin, "project fields");
  await admin.getByRole("button", { name: "Save fields for Bug" }).click();
  await expect(admin.getByRole("status").filter({ hasText: "Saved. Bug now shows these fields." })).toBeVisible();
  await expect(admin.getByLabel("Item type").locator("option:checked")).toHaveText("Bug (2 fields)");

  await admin.goto(`/projects/${ids.projectKey}/settings/board`);
  await admin.getByLabel("Card field 1").selectOption({ label: "Area (Single choice)" });
  await admin.getByRole("button", { name: "Save card fields" }).click();
  await expect(admin.getByLabel("Card field 1").locator("option:checked")).toHaveText("Area (Single choice)");
});

test("a member can't create a Bug without the required field, then creates one (7.3, D14)", async () => {
  await first.goto(`/projects/${ids.projectKey}/items/new`);
  const create = async (area: string | null) => {
    await first.getByRole("combobox", { name: "Type", exact: true }).selectOption({ label: "Bug" });
    await first.getByLabel("Summary").fill("Search shows sold-out stock");
    await expect(first.getByLabel("Area (required)")).toBeVisible();
    await expect(first.getByText("Which part of the shop")).toBeVisible();
    if (area) await first.getByLabel("Area (required)").selectOption({ label: area });
    await first.getByRole("button", { name: "Create item" }).click();
  };
  await create(null);
  await expect(first.getByText(/required fields must be filled/)).toBeVisible();
  await create("Search");
  await expect(first).toHaveURL(new RegExp(`/items/${key(1)}$`));
  await expect(areaOf(first).locator("option:checked")).toHaveText("Search");
});

test("another browser sees values change live, and the board card shows the chosen field (7.2, 7.4, D19)", async () => {
  await openLive(second, `/items/${key(1)}`);
  await expect(areaOf(second).locator("option:checked")).toHaveText("Search");

  await areaOf(first).selectOption({ label: "Checkout" });
  // Saved once the first browser shows it.
  await expect(areaOf(first).locator("option:checked")).toHaveText("Checkout");
  await expect(areaOf(second).locator("option:checked")).toHaveText("Checkout", LIVE);

  await details(first).getByRole("button", { name: "Edit Reviewers" }).click();
  await details(first).getByRole("combobox", { name: "Add to Reviewers" }).fill("Cara");
  await first.getByRole("option", { name: "Cara Castillo" }).click();
  await details(first).getByRole("button", { name: "Save", exact: true }).click();
  await expect(details(second)).toContainText("Cara Castillo", LIVE);
  await expect(details(second)).toContainText("Who checks the fix");
  await expectAccessible(second, "item with custom fields");

  await first.goto(`/projects/${ids.projectKey}/board`);
  const card = first.getByTestId("card-fields");
  await expect(card).toContainText("Area:");
  await expect(card).toContainText("Checkout");
});

test("removing the field from the project hides it on open screens; adding it back shows the old value (7.5)", async () => {
  await openLive(second, `/items/${key(1)}`);
  const setBug = async (shown: string, change: () => Promise<void>) => {
    await admin.goto(`/projects/${ids.projectKey}/settings/fields`);
    await admin.getByLabel("Item type").selectOption({ label: shown });
    await change();
    await admin.getByRole("button", { name: "Save fields for Bug" }).click();
    await expect(admin.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
  };
  await setBug("Bug (2 fields)", () => admin.getByRole("button", { name: "Remove Area" }).click());
  await expect(areaOf(second)).toHaveCount(0, LIVE);
  await expect(details(second)).toContainText("Cara Castillo");

  await setBug("Bug (1 field)", async () => {
    await admin.getByLabel("Add a field").selectOption({ label: "Area (Single choice)" });
    await admin.getByRole("button", { name: "Add", exact: true }).click();
  });
  await expect(areaOf(second).locator("option:checked")).toHaveText("Checkout", LIVE);
});

test("an organization admin with no role in a project still can't open it or its field setup (D13)", async () => {
  for (const url of [`/projects/${otherKey}/items`, `/projects/${otherKey}/settings/fields`]) {
    expect((await admin.goto(url))!.status(), url).toBe(404);
  }
  // Members can't open the project's field setup either.
  expect((await first.goto(`/projects/${ids.projectKey}/settings/fields`))!.status()).toBe(404);
  await first.goto("/admin/fields");
  await expect(first.getByRole("button", { name: "Add field" })).toHaveCount(0);
  await expect(first.getByText("Area")).toHaveCount(0);
});
