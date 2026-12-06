import { execFileSync } from "node:child_process";

import { expect, test, type Browser, type Page } from "@playwright/test";

import { testWebProcessEnv } from "../../src/config/tooling-env";

const PASSWORD = "correct horse battery";
const ADMIN = "dora.flow@example.com";
const FIRST = "eli.flow@example.com";
const SECOND = "fay.flow@example.com";
/** Live changes reach another browser within this (Phase 5 Tests). */
const LIVE = { timeout: 2_000 };
/** The status move runs in the web process's job runner, which looks every 5 seconds (D14). */
const JOB = { timeout: 15_000 };

// Tests share one database and build on each other.
test.describe.configure({ mode: "serial", retries: 0 });

let dora: Page;
let eli: Page;
let fay: Page;
let ids: { projectKey: string; sbuId: string };
let itemUrl: string;

async function signIn(browser: Browser, email: string) {
  const page = await (await browser.newContext()).newPage();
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

const details = (page: Page) => page.getByRole("complementary", { name: "Details" });
const statusButton = (page: Page, name: string) =>
  details(page).getByRole("button", { name: `Status: ${name}. Change status` });

/** Opens the status menu and picks a move. */
async function moveTo(page: Page, from: string, to: string) {
  await statusButton(page, from).click();
  await details(page).getByRole("button", { name: new RegExp(`^Move to ${to}`) }).click();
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
      "FLOW",
      "Flow Desk",
    ],
    { env: testWebProcessEnv("dev"), encoding: "utf8" },
  );
  ids = JSON.parse(output.trim().split("\n").at(-1)!);
  dora = await signIn(browser, ADMIN);
  eli = await signIn(browser, FIRST);
  fay = await signIn(browser, SECOND);

  await eli.goto(`/projects/${ids.projectKey}/items/new`);
  await eli.getByLabel("Type").selectOption({ label: "Task" });
  await eli.getByLabel("Summary").fill("Calibrate the rain gauge");
  await eli.getByRole("button", { name: "Create item" }).click();
  itemUrl = `/items/${ids.projectKey}-1`;
  await expect(eli).toHaveURL(new RegExp(`${itemUrl}$`));
});

test("a member reads the workflow; new items start in its first status (3.2, D4, D15)", async () => {
  await eli.getByRole("navigation", { name: "Project" }).getByRole("link", { name: "Workflow" }).click();
  await expect(eli.getByRole("heading", { level: 1 })).toHaveText("Workflow");
  await expect(eli.getByText("Version 1.")).toBeVisible();
  await expect(eli.getByRole("img", { name: "Workflow diagram: 5 statuses and 5 transitions." })).toBeVisible();
  // Members don't get the editor.
  await expect(eli.getByRole("button", { name: "Publish" })).toHaveCount(0);

  await eli.goto(itemUrl);
  await expect(statusButton(eli, "Backlog")).toBeVisible();
});

test("an admin adds a rule and publishes; an open item screen updates and the move waits for the field (3.3, 3.5, D17)", async () => {
  await openLive(eli, itemUrl);
  await openLive(fay, itemUrl);

  await dora.goto(`/projects/${ids.projectKey}/workflow`);
  const intoReview = dora.getByRole("group", { name: "Transition 4" });
  await expect(intoReview.getByRole("combobox", { name: "To", exact: true }).locator("option:checked")).toHaveText("In review");
  await intoReview.getByRole("checkbox", { name: "Due date" }).check();
  await dora.getByRole("button", { name: "Publish" }).click();
  await expect(dora.getByText("Published. Items use the new workflow now.")).toBeVisible();
  await expect(dora.getByText("Version 2.")).toBeVisible();

  // Eli's open screen learns of the new rule without reloading.
  await statusButton(eli, "Backlog").click();
  const review = details(eli).getByRole("button", { name: /^Move to In review/ });
  await expect(review).toContainText("Needs due date", LIVE);
  await expect(review).toBeDisabled();
  await eli.keyboard.press("Escape");

  await eli.getByRole("button", { name: "Edit due date" }).click();
  await eli.getByLabel("Due date").fill("2027-04-01");
  await eli.getByRole("button", { name: "Save", exact: true }).click();
  await expect(details(eli).getByText("1 Apr 2027")).toBeVisible();
  await moveTo(eli, "Backlog", "In review");
  await expect(statusButton(eli, "In review")).toBeVisible();
  // Fay, on the same item, sees the move.
  await expect(statusButton(fay, "In review")).toBeVisible(LIVE);
});

test("moving into Done asks for a resolution, and leaving Done clears it (3.6, D10)", async () => {
  await moveTo(eli, "In review", "Done");
  await eli.getByLabel("Resolution for Done").selectOption({ label: "Won't do" });
  await eli.getByRole("button", { name: "Move to Done", exact: true }).click();
  await expect(statusButton(eli, "Done")).toBeVisible();
  await expect(details(eli).getByText("Won't do")).toBeVisible();
  await expect(details(fay).getByText("Won't do")).toBeVisible(LIVE);

  // Fay moves it back, and Eli sees it.
  await moveTo(fay, "Done", "Selected");
  await expect(statusButton(fay, "Selected")).toBeVisible();
  await expect(statusButton(eli, "Selected")).toBeVisible(LIVE);
  await expect(details(eli).getByText("Resolution", { exact: true })).toHaveCount(0);
  await eli.getByRole("tab", { name: "History" }).click();
  await expect(eli.getByText(/changed the resolution from\s*Won't do\s*to\s*none/)).toBeVisible();
});

test("removing a status that holds items asks where they go, and they move (3.3, C1, D14)", async () => {
  await dora.goto(`/projects/${ids.projectKey}/workflow`);
  await dora.getByRole("button", { name: "Remove Selected" }).click();
  await expect(dora.getByRole("button", { name: "Publish" })).toBeDisabled();
  await dora.getByLabel("Selected (1 item) moves to").selectOption({ label: "Backlog" });
  await dora.getByRole("button", { name: "Publish" }).click();
  await expect(dora.getByText("Published. Items in removed statuses are being moved.")).toBeVisible();

  await expect(statusButton(eli, "Backlog")).toBeVisible(JOB);
  await expect(eli.getByText(/moved the item from\s*Selected\s*to\s*Backlog\s*by\s*changing the workflow/)).toBeVisible();
  await dora.reload();
  await expect(dora.getByText("Version 3.")).toBeVisible();
  await expect(dora.getByText(/still in removed statuses/)).toHaveCount(0);
});
