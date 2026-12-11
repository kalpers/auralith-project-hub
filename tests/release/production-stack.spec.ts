import http from "node:http";

import { expect, test, type Browser, type Page } from "@playwright/test";

import { compose, emptyBackupFolder, migrateExitCode, removeStack, startStack, tools } from "./stack";

/**
 * The production stack end to end (Phase 22 D18): the image, Caddy over HTTPS, migrations as a
 * one-shot service, the tools, files on the volume, live updates through the proxy, and a backup
 * restored into a fresh stack. Runs against deploy/compose.yml with tests/release/release.env.
 */

const ADMIN = "rhea.release@example.com";
const NAME = "Rhea Release";
const PASSWORD = "correct horse battery staple";
const KEY = "REL";
const SUMMARY = "Check the release";
const FILE_TEXT = "Shipped in a container.\n";
const SAVED = { timeout: 15_000 };
/** Live changes reach another browser within 2 seconds (4.6), plus the proxy. */
const LIVE = { timeout: 5_000 };

test.describe.configure({ mode: "serial", retries: 0, timeout: 240_000 });

let first: Page;
let second: Page;
let itemUrl: string;

/**
 * Chromium aborts a navigation with ERR_NETWORK_CHANGED when Docker adds or removes a network
 * interface on the runner, which happens whenever the stack is recreated. Only that error is retried.
 */
async function gotoAfterNetworkChange(page: Page, path: string): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await page.goto(path);
      return;
    } catch (error) {
      if (attempt >= 5 || !String(error).includes("ERR_NETWORK_CHANGED")) throw error;
      await page.waitForTimeout(1_000);
    }
  }
}

async function signIn(browser: Browser): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await gotoAfterNetworkChange(page, "/sign-in");
  await page.getByLabel("Email").fill(ADMIN);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { level: 1, name: `Welcome, ${NAME}` })).toBeVisible(SAVED);
  return page;
}

const section = (page: Page, title: string) =>
  page.locator("section", { has: page.getByRole("heading", { level: 2, name: title, exact: true }) });

/** The attachment's bytes, fetched by the page itself so the request goes through the proxy. */
async function downloadText(page: Page): Promise<string> {
  const href = await page.getByRole("list", { name: "Attachments" }).getByRole("link", { name: /release-notes\.txt/ }).first().getAttribute("href");
  if (!href) throw new Error("No download link");
  return page.evaluate(async (address) => (await fetch(address)).text(), href);
}

/** One plain HTTP request to the proxy on port 80, for the test host name, without following redirects. */
function plainHttp(path: string): Promise<{ status: number; location: string | undefined }> {
  return new Promise((resolve, reject) => {
    const request = http.get({ host: "127.0.0.1", port: 80, path, headers: { host: "projects.test" } }, (response) => {
      response.resume();
      resolve({ status: response.statusCode ?? 0, location: response.headers.location });
    });
    request.setTimeout(10_000, () => request.destroy(new Error("No answer on port 80")));
    request.on("error", reject);
  });
}

test.beforeAll(() => {
  test.setTimeout(600_000);
  removeStack();
  emptyBackupFolder();
  startStack();
});

test.afterAll(() => {
  removeStack();
});

test("migrations ran once as a one-shot service, and the site answers over HTTPS", async ({ page }) => {
  expect(migrateExitCode()).toBe(0);
  const response = await page.goto("/api/health");
  expect(response?.status()).toBe(200);
  expect(await response?.json()).toEqual({ status: "ok", database: "connected" });
  expect(response?.headers()["strict-transport-security"]).toContain("max-age=");
  expect(page.url()).toMatch(/^https:\/\//);

  // Plain HTTP is sent to HTTPS by the proxy. Asked from Node rather than the browser: Chromium
  // aborts a navigation with ERR_NETWORK_CHANGED when Docker changes the runner's interfaces.
  const plain = await plainHttp("/sign-in");
  expect(plain.status).toBe(308);
  expect(plain.location).toBe("https://projects.test/sign-in");
});

test("the first administrator is made with the tools, and signs in with Secure cookies", async ({ browser }) => {
  const output = tools("create-admin", "--email", ADMIN, "--name", NAME);
  const link = /https:\/\/projects\.test\S+/.exec(output)?.[0];
  if (!link) throw new Error("create-admin printed no link");

  const setup = await (await browser.newContext()).newPage();
  await setup.goto(link);
  await setup.getByLabel(/New password/).fill(PASSWORD);
  await setup.getByRole("button", { name: "Set password" }).click();
  await expect(setup.getByText("Your password is set.")).toBeVisible(SAVED);
  await setup.context().close();

  first = await signIn(browser);
  const cookies = await first.context().cookies();
  expect(cookies.length).toBeGreaterThan(0);
  for (const cookie of cookies) expect(cookie, cookie.name).toMatchObject({ secure: true, httpOnly: true });
});

test("a project, an item, a file, and a live update in a second browser", async ({ browser }) => {
  // An organization admin has no project access (README), so they make an SBU and run it.
  await first.goto("/sbus");
  await first.getByLabel("Name", { exact: true }).fill("Release crew");
  await first.getByRole("button", { name: "Create SBU" }).click();
  await expect(first.getByText("SBU created.")).toBeVisible(SAVED);
  await first.getByRole("link", { name: "Release crew" }).click();
  const members = section(first, "Members");
  await members.getByLabel("Name", { exact: true }).fill(NAME);
  await members.getByLabel("Email").fill(ADMIN);
  await members.getByRole("button", { name: "Add or invite" }).click();
  await expect(first.getByText("Added.")).toBeVisible(SAVED);
  await first.reload();
  await first.getByRole("listitem", { name: NAME }).getByRole("button", { name: "Make SBU administrator" }).click();
  await expect(first.getByRole("listitem", { name: NAME }).getByRole("button", { name: "Remove SBU administrator" })).toBeVisible(SAVED);

  await first.reload();
  const create = section(first, "Create a project");
  await create.getByLabel("Name", { exact: true }).fill("Release check");
  await create.getByLabel("Key").fill(KEY);
  await create.getByLabel("Template").selectOption("kanban");
  await create.getByRole("button", { name: "Create project" }).click();
  await expect(first).toHaveURL(`/projects/${KEY}`, SAVED);

  await first.goto(`/projects/${KEY}/items/new`);
  await first.getByLabel("Summary").fill(SUMMARY);
  await first.getByRole("button", { name: "Create item" }).click();
  await expect(first.getByRole("heading", { level: 1 })).toHaveText(SUMMARY, SAVED);
  itemUrl = new URL(first.url()).pathname;

  // The second browser watches the item through the proxy's event stream.
  second = await signIn(browser);
  await second.goto(itemUrl);
  await expect(second.getByTestId("live")).toHaveAttribute("data-state", "open", SAVED);
  await first.getByLabel("Attach files").setInputFiles([
    { name: "release-notes.txt", mimeType: "text/plain", buffer: Buffer.from(FILE_TEXT) },
  ]);
  await expect(first.getByRole("status").filter({ hasText: "1 file attached." })).toBeVisible(SAVED);
  await expect(second.getByRole("list", { name: "Attachments" })).toContainText("release-notes.txt", LIVE);
  expect(await downloadText(second)).toBe(FILE_TEXT);
});

test("a backup taken with the tools restores into a fresh stack", async ({ browser }) => {
  test.setTimeout(600_000);
  expect(tools("backup", "--to", "/backups/release")).toContain("the database and 1 files");
  expect(tools("backup-verify", "--from", "/backups/release")).toContain("is complete");
  await first.context().close();
  await second.context().close();

  // A new server: no database, no files. Only PostgreSQL starts before the restore.
  compose("down", "--volumes", "--timeout", "20");
  compose("up", "--detach", "--wait", "--wait-timeout", "120", "postgres");
  expect(tools("backup-restore", "--from", "/backups/release")).toContain("Restored the backup");
  startStack();
  expect(migrateExitCode()).toBe(0);

  const page = await signIn(browser);
  await gotoAfterNetworkChange(page, itemUrl);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(SUMMARY, SAVED);
  expect(await downloadText(page)).toBe(FILE_TEXT);
});
