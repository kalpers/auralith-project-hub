import { execFileSync } from "node:child_process";
import { globSync } from "node:fs";

import { expect, test, type Browser, type Page } from "@playwright/test";

import { testWebProcessEnv } from "../../src/config/tooling-env";
import { currentCode } from "../helpers/two-step-code";

const ADMIN = "admin@example.com";
const PASSWORD = "correct horse battery";
const NEW_PASSWORD = "another good passphrase";

// Every page, and what it does for someone who isn't signed in.
const PAGES: Record<string, "public" | "signed in" | "admin"> = {
  "/": "signed in",
  "/account": "signed in",
  "/account/notifications": "signed in",
  "/admin/archived-projects": "admin",
  "/admin/audit": "admin",
  "/admin/fields": "admin",
  "/admin/github": "admin",
  "/admin/groups": "admin",
  "/admin/item-types": "admin",
  "/admin/link-types": "admin",
  "/admin/priorities": "admin",
  "/admin/resolutions": "admin",
  "/admin/settings": "admin",
  "/admin/users": "admin",
  "/admin/users/[userId]": "admin",
  "/bulk/[id]": "signed in",
  "/bulk/new": "signed in",
  "/dashboards": "signed in",
  "/dashboards/[id]": "signed in",
  "/filters": "signed in",
  "/filters/[id]": "signed in",
  "/groups/[groupId]": "signed in",
  "/invitation": "public",
  "/items/[key]": "signed in",
  "/items/[key]/clone": "signed in",
  "/items/[key]/move": "signed in",
  "/notifications": "signed in",
  "/people/[userId]": "signed in",
  "/projects": "signed in",
  "/projects/[key]": "signed in",
  "/projects/[key]/backlog": "signed in",
  "/projects/[key]/board": "signed in",
  "/projects/[key]/items": "signed in",
  "/projects/[key]/items/new": "signed in",
  "/projects/[key]/components": "signed in",
  "/projects/[key]/releases": "signed in",
  "/projects/[key]/releases/[versionId]": "signed in",
  "/projects/[key]/reports": "signed in",
  "/projects/[key]/reports/[report]": "signed in",
  "/projects/[key]/settings": "signed in",
  "/projects/[key]/import": "signed in",
  "/projects/[key]/import/[runId]": "signed in",
  "/projects/[key]/settings/board": "signed in",
  "/projects/[key]/settings/development": "signed in",
  "/projects/[key]/settings/fields": "signed in",
  "/projects/[key]/settings/item-types": "signed in",
  "/projects/[key]/settings/lifecycle": "signed in",
  "/projects/[key]/settings/requests": "signed in",
  "/projects/[key]/settings/restricted": "signed in",
  "/projects/[key]/timeline": "signed in",
  "/projects/[key]/trash": "signed in",
  "/projects/[key]/workflow": "signed in",
  "/reset": "public",
  "/reset/complete": "public",
  "/sbus": "signed in",
  "/sbus/[sbuId]": "signed in",
  "/sbus/[sbuId]/audit": "signed in",
  "/sbus/[sbuId]/people/[userId]": "signed in",
  "/search": "signed in",
  "/sign-in": "public",
  "/two-step-setup": "signed in",
};
const address = (page: string) =>
  page
    .replace("[userId]", crypto.randomUUID())
    .replace("[sbuId]", crypto.randomUUID())
    .replace("[groupId]", crypto.randomUUID())
    .replace("[id]", crypto.randomUUID())
    .replace("[versionId]", crypto.randomUUID())
    .replace("[runId]", crypto.randomUUID())
    .replace("[report]", "burndown")
    .replace("[key]", "WEB");

// Tests share one database and build on each other.
// A retry would start again with the accounts already there.
test.describe.configure({ mode: "serial", retries: 0 });

async function signIn(page: Page, email: string, password = PASSWORD) {
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

async function setPassword(page: Page, link: string, password = PASSWORD) {
  await page.goto(link);
  await expect(page).not.toHaveURL(/#/);
  await page.getByLabel(/New password/).fill(password);
  await page.getByRole("button", { name: "Set password" }).click();
  await expect(page.getByText("Your password is set.")).toBeVisible();
}

/** Home greets the person by name (Phase 3 D9). */
const welcome = (page: Page, name: string) =>
  expect(page.getByRole("heading", { level: 1, name: `Welcome, ${name}` })).toBeVisible();

/** Account and admin links, and sign-out, are in the person menu (Phase 3 D7). */
async function openPersonMenu(page: Page) {
  await page.getByRole("button", { name: /^Your account, / }).click();
}

async function newPage(browser: Browser) {
  return (await browser.newContext()).newPage();
}

async function adminPage(browser: Browser) {
  const page = await newPage(browser);
  await signIn(page, ADMIN);
  await welcome(page, "Ada Admin");
  return page;
}

async function shownLink(page: Page) {
  return page.getByLabel("Link", { exact: true }).inputValue();
}

async function inviteAndAccept(browser: Browser, name: string, email: string) {
  const admin = await adminPage(browser);
  await admin.goto("/admin/users");
  await admin.getByLabel("Name").fill(name);
  await admin.getByLabel("Email").fill(email);
  await admin.getByRole("button", { name: "Invite" }).click();
  const link = await shownLink(admin);
  const person = await newPage(browser);
  await setPassword(person, link);
  return { admin, person };
}

test("the page list is complete, and pages need sign-in", async ({ page }) => {
  // A cold `next dev` compiles each page on first visit.
  test.setTimeout(120_000);
  const found = globSync("src/app/**/page.tsx").map(
    (file) =>
      file.replaceAll("\\", "/").replace(/^src\/app/, "").replace(/\/page\.tsx$/, "") || "/",
  );
  expect(found.sort()).toEqual(Object.keys(PAGES).sort());

  for (const [path, access] of Object.entries(PAGES)) {
    const response = await page.goto(address(path));
    if (access === "public") await expect(page).toHaveURL(path);
    else await expect(page, path).toHaveURL("/sign-in");
    expect(response!.headers()["referrer-policy"]).toBe("no-referrer");
    expect(response!.headers()["cache-control"], path).toContain("no-store");
  }
});

test("the first administrator is set up with a command", async ({ page }) => {
  const output = execFileSync(
    process.execPath,
    [
      "node_modules/tsx/dist/cli.mjs",
      "src/cli/create-admin.ts",
      "--email",
      ADMIN,
      "--name",
      "Ada Admin",
    ],
    { env: testWebProcessEnv("dev"), encoding: "utf8" },
  );
  const link = /http\S+/.exec(output)![0];
  await setPassword(page, link);

  await page.goto(link);
  await page.getByLabel(/New password/).fill(NEW_PASSWORD);
  await page.getByRole("button", { name: "Set password" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "isn't valid" })).toBeVisible();

  await signIn(page, ADMIN, "wrong password here");
  await expect(page.getByText("Sign-in failed.")).toBeVisible();
  await signIn(page, ADMIN);
  await welcome(page, "Ada Admin");
});

test("an invited person signs in and out, and can't reach admin pages", async ({ browser }) => {
  const { person } = await inviteAndAccept(browser, "Uma User", "uma@example.com");
  await signIn(person, "uma@example.com");
  await welcome(person, "Uma User");
  await openPersonMenu(person);
  await expect(person.getByRole("link", { name: "My account" })).toBeVisible();
  await expect(person.getByRole("link", { name: "Users" })).toHaveCount(0);
  await expect(person.getByRole("link", { name: "Organization settings" })).toHaveCount(0);
  for (const [path, access] of Object.entries(PAGES)) {
    if (access !== "admin") continue;
    expect((await person.goto(address(path)))!.status(), path).toBe(404);
  }

  const cookies = await person.context().cookies();
  const session = cookies.find(({ name }) => name === "auralith_projects.session")!;
  expect(session).toMatchObject({ httpOnly: true, sameSite: "Lax" });
  expect(await (await person.request.get("/api/auth/session")).text()).not.toMatch(
    /sessionToken|uma@/,
  );

  await person.goto("/");
  await openPersonMenu(person);
  await person.getByRole("button", { name: "Sign out" }).click();
  await expect(person).toHaveURL("/sign-in");
  // The old cookie no longer works, even if someone kept it.
  await person.context().addCookies([session]);
  await person.goto("/");
  await expect(person).toHaveURL("/sign-in");
});

test("sign-in from another site is refused", async ({ request }) => {
  const response = await request.post("/api/auth/callback/credentials", {
    headers: { origin: "http://evil.example" },
    form: { email: ADMIN, password: PASSWORD },
  });
  expect(response.status()).toBe(403);
});

test("an admin hands over a reset link, and the user is told", async ({ browser }) => {
  const { admin, person } = await inviteAndAccept(browser, "Remy Reset", "remy@example.com");
  await admin.goto("/admin/users");
  await admin.getByRole("link", { name: "Remy Reset" }).click();
  await admin.getByRole("button", { name: "Make a password reset" }).click();
  await setPassword(person, await shownLink(admin), NEW_PASSWORD);
  await signIn(person, "remy@example.com", NEW_PASSWORD);
  await expect(person.getByText("administrator made a password reset link")).toBeVisible();
  await person.getByRole("button", { name: "Dismiss" }).first().click();
  await expect(person.getByText("administrator made a password reset link")).toHaveCount(0);
});

test("the public reset page says the same for anyone", async ({ page }) => {
  for (const email of [ADMIN, "nobody@example.com"]) {
    await page.goto("/reset");
    await page.getByLabel("Email").fill(email);
    await page.getByRole("button", { name: "Send a link" }).click();
    await expect(page.getByText("If this address has an account")).toBeVisible();
  }
});

test("two-step sign-in is set up and used", async ({ browser }) => {
  const { person } = await inviteAndAccept(browser, "Toni Two", "toni@example.com");
  await signIn(person, "toni@example.com");
  await welcome(person, "Toni Two");
  await openPersonMenu(person);
  await person.getByRole("link", { name: "My account" }).click();
  const setup = person.getByRole("button", { name: "Start setup" });
  await setup.locator("xpath=ancestor::form").getByLabel("Current password").fill(PASSWORD);
  await setup.click();
  const secret = await person.getByTestId("setup-key").innerText();
  await person.getByLabel("Code from your app").fill(currentCode(secret, -30_000));
  await person.getByRole("button", { name: "Turn on two-step sign-in" }).click();
  await expect(person.getByLabel("Recovery codes").getByRole("listitem")).toHaveCount(10);

  const second = await newPage(browser);
  await signIn(second, "toni@example.com");
  await second.getByLabel(/Code from your authenticator app/).fill(currentCode(secret));
  await second.getByRole("button", { name: "Sign in" }).click();
  await welcome(second, "Toni Two");
});

test("deactivation ends a live session", async ({ browser }) => {
  const { admin, person } = await inviteAndAccept(browser, "Dana Done", "dana@example.com");
  await signIn(person, "dana@example.com");
  await welcome(person, "Dana Done");
  await admin.goto("/admin/users");
  await admin.getByRole("link", { name: "Dana Done" }).click();
  await admin.getByRole("button", { name: "Deactivate" }).click();
  await expect(
    admin.getByRole("definition").filter({ hasText: "deactivated" }),
  ).toBeVisible();
  await person.goto("/account");
  await expect(person).toHaveURL("/sign-in");
  await signIn(person, "dana@example.com");
  await expect(person.getByText("Sign-in failed.")).toBeVisible();
});

test("required two-step sends people to set it up", async ({ browser }) => {
  const { admin, person } = await inviteAndAccept(browser, "Rita Required", "rita@example.com");
  await signIn(person, "rita@example.com");
  await welcome(person, "Rita Required");

  // Refused until the admin has it.
  await admin.goto("/admin/settings");
  await admin.getByRole("checkbox").check();
  await admin.getByRole("button", { name: "Save" }).click();
  await expect(admin.getByText("Set up two-step sign-in for yourself")).toBeVisible();

  await admin.goto("/account");
  const setup = admin.getByRole("button", { name: "Start setup" });
  await setup.locator("xpath=ancestor::form").getByLabel("Current password").fill(PASSWORD);
  await setup.click();
  const secret = await admin.getByTestId("setup-key").innerText();
  await admin.getByLabel("Code from your app").fill(currentCode(secret));
  await admin.getByRole("button", { name: "Turn on two-step sign-in" }).click();
  await expect(admin.getByLabel("Recovery codes")).toBeVisible();
  await admin.goto("/admin/settings");
  await admin.getByRole("checkbox").check();
  await admin.getByRole("button", { name: "Save" }).click();
  await expect(admin.getByText("Saved.")).toBeVisible();

  for (const path of ["/", "/account", "/admin/users"]) {
    await person.goto(path);
    await expect(person).toHaveURL("/two-step-setup");
  }
  await person.getByLabel("Current password").fill(PASSWORD);
  await person.getByRole("button", { name: "Start setup" }).click();
  const theirs = await person.getByTestId("setup-key").innerText();
  await person.getByLabel("Code from your app").fill(currentCode(theirs));
  await person.getByRole("button", { name: "Turn on two-step sign-in" }).click();
  await expect(person.getByLabel("Recovery codes")).toBeVisible();
  await person.getByRole("link", { name: /Continue/ }).click();
  await welcome(person, "Rita Required");
});
