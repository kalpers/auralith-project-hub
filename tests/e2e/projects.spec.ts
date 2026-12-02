import { execFileSync } from "node:child_process";

import { expect, test, type Browser, type Page } from "@playwright/test";

import { testWebProcessEnv } from "../../src/config/tooling-env";

const PASSWORD = "correct horse battery";
const ORGANIZATION_ADMIN = "orla.projects@example.com";
const SBU_ADMIN = "sana.projects@example.com";
const OTHER = "omar.projects@example.com";
const MEMBER = "mia.projects@example.com";

// Tests share one database and build on each other.
test.describe.configure({ mode: "serial", retries: 0 });

let orla: Page;
let sana: Page;
let omar: Page;
let mia: Page;
let sbuAddress: string;

async function signIn(browser: Browser, email: string) {
  const page = await (await browser.newContext()).newPage();
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { level: 1, name: /^Welcome, / })).toBeVisible();
  return page;
}

/** A screen's section, found by its heading. */
const section = (page: Page, title: string) =>
  page.locator("section", { has: page.getByRole("heading", { level: 2, name: title, exact: true }) });

/** Missing and refused screens both answer 404 (Phase 4 D21). */
async function expectHidden(page: Page, url: string) {
  expect((await page.goto(url))!.status(), url).toBe(404);
}

test.beforeAll(async ({ browser }) => {
  execFileSync(
    process.execPath,
    [
      "node_modules/tsx/dist/cli.mjs",
      "tests/helpers/project-accounts.ts",
      ORGANIZATION_ADMIN,
      SBU_ADMIN,
      OTHER,
      PASSWORD,
    ],
    { env: testWebProcessEnv("dev"), encoding: "utf8" },
  );
  orla = await signIn(browser, ORGANIZATION_ADMIN);
});

test("an organization admin creates an SBU and appoints its admin (C1)", async ({ browser }) => {
  await orla.goto("/sbus");
  await orla.getByLabel("Name", { exact: true }).fill("Coastal Survey");
  await orla.getByRole("button", { name: "Create SBU" }).click();
  await expect(orla.getByText("SBU created.")).toBeVisible();
  await orla.getByRole("link", { name: "Coastal Survey" }).click();
  await expect(orla.getByRole("heading", { level: 1, name: "Coastal Survey" })).toBeVisible();
  sbuAddress = new URL(orla.url()).pathname;

  // An organization admin manages members but can't create projects or see groups (D2).
  await expect(orla.getByRole("heading", { name: "Create a project" })).toHaveCount(0);
  await expect(orla.getByRole("heading", { name: "Groups" })).toHaveCount(0);

  const members = section(orla, "Members");
  await members.getByLabel("Name", { exact: true }).fill("Sana Sato");
  await members.getByLabel("Email").fill(SBU_ADMIN);
  await members.getByRole("button", { name: "Add or invite" }).click();
  await expect(orla.getByText("Added.")).toBeVisible();
  await orla.reload();
  const sanaRow = orla.getByRole("listitem", { name: "Sana Sato" });
  await sanaRow.getByRole("button", { name: "Make SBU administrator" }).click();
  await expect(sanaRow.getByRole("button", { name: "Remove SBU administrator" })).toBeVisible();

  sana = await signIn(browser, SBU_ADMIN);
});

test("the SBU admin invites a member, who accepts (D6)", async ({ browser }) => {
  await sana.goto(sbuAddress);
  const members = section(sana, "Members");
  await members.getByLabel("Name", { exact: true }).fill("Mia Moreau");
  await members.getByLabel("Email").fill(MEMBER);
  await members.getByRole("button", { name: "Add or invite" }).click();
  const link = await sana.getByLabel("Link", { exact: true }).inputValue();

  const page = await (await browser.newContext()).newPage();
  await page.goto(link);
  await expect(page).not.toHaveURL(/#/);
  await page.getByLabel(/New password/).fill(PASSWORD);
  await page.getByRole("button", { name: "Set password" }).click();
  await expect(page.getByText("Your password is set.")).toBeVisible();
  await page.context().close();
  mia = await signIn(browser, MEMBER);
});

test("the SBU admin creates a group and a project", async () => {
  await sana.goto(sbuAddress);
  await sana.getByLabel("Group name").fill("Divers");
  await sana.getByRole("button", { name: "Create group" }).click();
  await expect(sana.getByText("Group created.")).toBeVisible();
  await sana.reload();
  await sana.getByRole("link", { name: "Divers" }).click();
  await sana.getByRole("button", { name: "Add Mia Moreau" }).click();
  await expect(
    section(sana, "Members").getByRole("listitem", { name: "Mia Moreau" }),
  ).toBeVisible();

  await sana.goto(sbuAddress);
  const create = section(sana, "Create a project");
  await create.getByLabel("Name", { exact: true }).fill("Tide gauges");
  // The key follows the name until it is edited (D10).
  await expect(create.getByLabel("Key")).toHaveValue("TG");
  await create.getByLabel("Key").fill("tide");
  await expect(create.getByLabel("Key")).toHaveValue("TIDE");
  await create.getByLabel("Template").selectOption("kanban");
  await create.getByLabel("Description").fill("Sensors along the coast.");
  await create.getByRole("button", { name: "Create project" }).click();
  await expect(sana).toHaveURL("/projects/TIDE");
  await expect(sana.getByRole("heading", { level: 1, name: "Tide gauges" })).toBeVisible();
  await expect(sana.getByText("Kanban")).toBeVisible();

  // The member sees it through the SBU (12.4).
  await mia.goto("/projects");
  await mia.getByRole("link", { name: "Tide gauges" }).click();
  await expect(mia.getByRole("heading", { level: 1, name: "Tide gauges" })).toBeVisible();
  await expect(mia.getByRole("link", { name: "Settings" })).toHaveCount(0);
  await expectHidden(mia, "/projects/TIDE/settings");
});

test("another SBU's member can't see it until it is shared as Viewer (1.4)", async ({ browser }) => {
  omar = await signIn(browser, OTHER);
  await expectHidden(omar, "/projects/TIDE");
  await expectHidden(omar, "/projects/NOSUCH");
  await omar.goto("/projects");
  await expect(omar.getByRole("link", { name: "Tide gauges" })).toHaveCount(0);

  await sana.goto("/projects/TIDE/settings");
  const share = sana.getByRole("listitem", { name: "Give a role: Harbor Operations" });
  // Another SBU can't be made Administrator.
  await expect(share.getByLabel("Role").locator("option")).toHaveText(["Viewer", "Member"]);
  await share.getByRole("button", { name: "Give this role" }).click();
  await expect(sana.getByRole("listitem", { name: "Access: Harbor Operations" })).toBeVisible();

  await omar.goto("/projects/TIDE");
  await expect(omar.getByRole("heading", { level: 1, name: "Tide gauges" })).toBeVisible();
  await expect(omar.getByText("Browse the project")).toBeVisible();
  await expect(omar.getByText("Comment", { exact: true })).toHaveCount(0);
  await expectHidden(omar, "/projects/TIDE/settings");
});

test("a project admin adjusts the Viewer role, which applies at once (D18)", async () => {
  await sana.goto("/projects/TIDE/settings");
  const viewer = sana.getByRole("group", { name: "Viewer" });
  await viewer.getByLabel("Comment").check();
  await viewer.getByRole("button", { name: "Save Viewer" }).click();
  await expect(viewer.getByText("Saved.")).toBeVisible();

  await omar.goto("/projects/TIDE");
  await expect(omar.getByText("Comment", { exact: true })).toBeVisible();
});

test("removing someone from the SBU ends their access on the next request (12.8)", async () => {
  await mia.goto("/projects/TIDE");
  await expect(mia.getByRole("heading", { level: 1, name: "Tide gauges" })).toBeVisible();

  await sana.goto(sbuAddress);
  await sana
    .getByRole("listitem", { name: "Mia Moreau" })
    .getByRole("link", { name: "Review access or remove" })
    .click();
  await expect(sana.getByRole("heading", { level: 1, name: "Mia Moreau" })).toBeVisible();
  await sana.getByRole("button", { name: "Remove from SBU" }).click();
  await expect(sana.getByText("Removed from the SBU.")).toBeVisible();

  await expectHidden(mia, "/projects/TIDE");
  await mia.goto("/projects");
  await expect(mia.getByRole("link", { name: "Tide gauges" })).toHaveCount(0);
});

test("people without the right permissions are refused administration screens", async () => {
  for (const url of ["/admin/groups", "/projects/TIDE/settings", `${sbuAddress}/people/${crypto.randomUUID()}`]) {
    await expectHidden(omar, url);
  }
  // The organization admin sees no project without a role (D15).
  await expectHidden(orla, "/projects/TIDE");
  await orla.goto("/projects");
  await expect(orla.getByRole("link", { name: "Tide gauges" })).toHaveCount(0);
});
