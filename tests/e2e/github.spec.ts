import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";

import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type Page } from "@playwright/test";

import { TEST_GITHUB_PORT, TEST_GITHUB_WEBHOOK_SECRET, testWebProcessEnv } from "../../src/config/tooling-env";
import { signatureFor } from "../../src/modules/code-hosts/code-host-rules";
import type { FakeState } from "../helpers/fake-github";

// The GitHub integration (Phase 23), against the fake GitHub the test web server starts on port
// 7073. The web process's own worker reads GitHub and links deliveries, as in real use.

const PASSWORD = "correct horse battery";
const ADMIN = "ada.github@example.com";
const FIRST = "ben.github@example.com";
const SECOND = "cara.github@example.com";
const KEY = "GHUB";
const REPOSITORY = "harbour-org/tide-app";
const INSTALLATION = 9001;
const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
/** The worker polls every 5 seconds; a busy `next dev` adds more. */
const WORKER = { timeout: 45_000 };

test.describe.configure({ mode: "serial", retries: 0 });

let admin: Page;
let ben: Page;
let cara: Page;

async function signIn(browser: Browser, email: string) {
  const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
  await expect(async () => {
    await page.goto("/sign-in");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(PASSWORD);
    await page.getByRole("button", { name: "Sign in" }).click({ timeout: 10_000 });
    await expect(page.getByRole("heading", { level: 1, name: /^Welcome, / })).toBeVisible({ timeout: 10_000 });
  }).toPass({ timeout: 90_000 });
  return page;
}

async function expectAccessible(page: Page, label: string) {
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

const run = (script: string, ...args: string[]) =>
  execFileSync(process.execPath, ["node_modules/tsx/dist/cli.mjs", script, ...args], {
    env: testWebProcessEnv("dev"),
    encoding: "utf8",
  });

const sha = () => randomUUID().replaceAll("-", "").padEnd(40, "0").slice(0, 40);
const development = (page: Page) =>
  page.locator("section").filter({ has: page.getByRole("heading", { name: "Development", level: 2 }) });

/** Sends a signed push to the app's webhook receiver, as GitHub would. */
async function push(page: Page, branch: string, commits: { sha: string; message: string }[]) {
  const body = JSON.stringify({
    ref: `refs/heads/${branch}`,
    before: "0".repeat(40),
    after: sha(),
    deleted: false,
    commits: commits.map((commit) => ({
      id: commit.sha,
      message: commit.message,
      timestamp: new Date().toISOString(),
      url: `https://github.com/${REPOSITORY}/commit/${commit.sha}`,
      author: { name: "Dee Developer", email: "dee@example.com", username: "dee-dev" },
    })),
    repository: { id: 9101, full_name: REPOSITORY, default_branch: "main", html_url: `https://github.com/${REPOSITORY}`, private: true },
    installation: { id: INSTALLATION },
  });
  return page.request.post("/api/integrations/github/webhook", {
    headers: {
      "content-type": "application/json",
      "x-github-event": "push",
      "x-github-delivery": randomUUID(),
      "x-hub-signature-256": signatureFor(TEST_GITHUB_WEBHOOK_SECRET, body),
    },
    data: body,
  });
}

test.beforeAll(async ({ browser, request }) => {
  test.setTimeout(300_000);
  run("tests/helpers/item-accounts.ts", ADMIN, FIRST, SECOND, PASSWORD, KEY, "Harbour Code", "scrum", "org-admin");
  run("tests/helpers/github-fixtures.ts", KEY, FIRST);
  const now = new Date().toISOString();
  const state: FakeState = {
    installations: [
      {
        id: INSTALLATION,
        login: "harbour-org",
        repositories: [
          {
            id: 9101,
            fullName: REPOSITORY,
            defaultBranch: "main",
            private: true,
            branches: [
              { name: "main", sha: sha() },
              { name: `${KEY}-1-sign-in`, sha: sha() },
            ],
            pulls: [{ number: 12, title: `${KEY}-1 Sign in page`, state: "open", head: `${KEY}-1-sign-in`, base: "main", login: "dee-dev", updatedAt: now }],
            commits: [],
          },
        ],
      },
    ],
  };
  const response = await request.put(`http://127.0.0.1:${TEST_GITHUB_PORT}/_fake/state`, { data: state });
  expect(response.ok()).toBe(true);
  admin = await signIn(browser, ADMIN);
  ben = await signIn(browser, FIRST);
  cara = await signIn(browser, SECOND);
});

test("an organization admin reads the App's repositories and connects one to a project (D6, D25)", async () => {
  await admin.goto("/admin/github");
  await expect(admin.getByRole("heading", { level: 1, name: "GitHub" })).toBeVisible();
  await expect(admin.getByText("The App isn't installed anywhere yet.")).toBeVisible();
  await admin.getByRole("button", { name: "Refresh from GitHub" }).click();
  await expect(admin.getByText("Reading the App's installations from GitHub.")).toBeVisible();

  const repository = admin.getByRole("listitem", { name: `Repository: ${REPOSITORY}` });
  await expect(async () => {
    await admin.reload();
    await expect(repository).toBeVisible({ timeout: 2_000 });
  }).toPass(WORKER);
  await expect(repository.getByText("Not connected to any project.")).toBeVisible();
  await expectAccessible(admin, "GitHub settings");

  await repository.getByLabel(`Project for ${REPOSITORY}`).selectOption({ label: `${KEY} · Field work` });
  await repository.getByRole("button", { name: "Connect to project" }).click();
  // The form goes away once no project is left to choose, so the list itself is the confirmation.
  await expect(repository.getByRole("list", { name: `Projects connected to ${REPOSITORY}` })).toContainText(KEY);
  await expect(repository.getByText("Not connected to any project.")).toHaveCount(0);
  await admin.reload();
  await expect(admin.getByRole("list", { name: `Projects connected to ${REPOSITORY}` })).toContainText(KEY);

  // The project's administrator sees it, read only.
  await admin.goto(`/projects/${KEY}/settings/development`);
  await expect(admin.getByRole("list", { name: "Connected repositories" })).toContainText(REPOSITORY);
  await expectAccessible(admin, "Project GitHub settings");
});

test("an item shows what the catch-up found, and a new push arrives live (D5, D15, D20)", async () => {
  await ben.goto(`/items/${KEY}-1`);
  const panel = development(ben);
  await expect(async () => {
    await ben.reload();
    await expect(panel.getByRole("list", { name: "Pull requests" })).toContainText(`${REPOSITORY}#12`, { timeout: 2_000 });
  }).toPass(WORKER);
  await expect(panel.getByRole("list", { name: "Branches" })).toContainText(`${KEY}-1-sign-in`);
  await expect(panel.getByText(`${KEY}-1-sign-in-page`)).toBeVisible();
  await expect(panel.getByRole("button", { name: "Copy branch name" })).toBeVisible();
  await expectAccessible(ben, "Item with GitHub activity");

  // A push while the page is open shows without a reload.
  const commitSha = sha();
  const sent = await push(admin, "main", [{ sha: commitSha, message: `${KEY}-1 Add the sign-in form\n\nMore detail` }]);
  expect(sent.status()).toBe(202);
  await expect(panel.getByRole("list", { name: "Commits" })).toContainText("Add the sign-in form", WORKER);
  await expect(panel.getByRole("link", { name: commitSha.slice(0, 7) })).toHaveAttribute(
    "href",
    `https://github.com/${REPOSITORY}/commit/${commitSha}`,
  );
  await expect(panel.getByRole("link", { name: commitSha.slice(0, 7) })).toHaveAttribute("rel", "noopener noreferrer");
  await expect(panel.getByText("More detail")).toHaveCount(0);
});

test("a restricted item's GitHub activity reaches only those who can see it (D10, D14)", async () => {
  await push(admin, "main", [{ sha: sha(), message: `${KEY}-2 Draft the release notes` }]);
  await ben.goto(`/items/${KEY}-2`);
  await expect(async () => {
    await ben.reload();
    await expect(development(ben).getByRole("list", { name: "Commits" })).toContainText("Draft the release notes", { timeout: 2_000 });
  }).toPass(WORKER);

  // Cara is in the project but not the restriction: the item, and its activity, are not found.
  await cara.goto(`/items/${KEY}-2`);
  await expect(cara.getByRole("heading", { level: 1 })).toHaveText("Item not found");
  await expect(cara.getByText("Draft the release notes")).toHaveCount(0);
  // She sees the open item's activity.
  await cara.goto(`/items/${KEY}-1`);
  await expect(development(cara).getByRole("list", { name: "Commits" })).toContainText("Add the sign-in form");
});

test("the receiver refuses a body without the right signature (C2)", async () => {
  const body = JSON.stringify({ zen: "hello" });
  const refused = await admin.request.post("/api/integrations/github/webhook", {
    headers: { "x-github-event": "push", "x-github-delivery": randomUUID(), "x-hub-signature-256": `sha256=${"0".repeat(64)}` },
    data: body,
  });
  expect(refused.status()).toBe(401);
  expect(await refused.text()).not.toContain("zen");
});
