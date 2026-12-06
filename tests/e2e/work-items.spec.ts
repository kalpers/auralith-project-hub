import { execFileSync } from "node:child_process";

import { expect, test, type Browser, type Page } from "@playwright/test";

import { testWebProcessEnv } from "../../src/config/tooling-env";

const PASSWORD = "correct horse battery";
const ADMIN = "ada.items@example.com";
const FIRST = "ben.items@example.com";
const SECOND = "cara.items@example.com";
/** Live changes reach another browser within this (Phase 5 Tests). */
const LIVE = { timeout: 2_000 };

// Tests share one database and build on each other.
test.describe.configure({ mode: "serial", retries: 0 });

let ada: Page;
let ben: Page;
let cara: Page;
let ids: { projectKey: string; sbuId: string };

async function signIn(browser: Browser, email: string) {
  const page = await (await browser.newContext()).newPage();
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { level: 1, name: /^Welcome, / })).toBeVisible();
  return page;
}

/** Opens a screen and waits until its live stream is open. */
async function openLive(page: Page, url: string) {
  await page.goto(url);
  await expect(page.getByTestId("live")).toHaveAttribute("data-state", "open");
}

const heading = (page: Page) => page.getByRole("heading", { level: 1 });

test.beforeAll(async ({ browser }) => {
  const output = execFileSync(
    process.execPath,
    ["node_modules/tsx/dist/cli.mjs", "tests/helpers/item-accounts.ts", ADMIN, FIRST, SECOND, PASSWORD],
    { env: testWebProcessEnv("dev"), encoding: "utf8" },
  );
  ids = JSON.parse(output.trim().split("\n").at(-1)!);
  ada = await signIn(browser, ADMIN);
  ben = await signIn(browser, FIRST);
  cara = await signIn(browser, SECOND);
});

test("a member creates an item with a formatted description, and a subtask (2.1 to 2.5)", async () => {
  await ben.goto(`/projects/${ids.projectKey}`);
  await ben.getByRole("navigation", { name: "Project" }).getByRole("link", { name: "Items" }).click();
  await expect(heading(ben)).toHaveText("Items");
  await ben.getByRole("link", { name: "Create item" }).click();
  await expect(heading(ben)).toHaveText("Create item");

  await ben.getByLabel("Type").selectOption({ label: "Task" });
  await ben.getByLabel("Summary").fill("Replace the tide gauge batteries");
  const editor = ben.getByRole("textbox", { name: "Description" });
  await editor.click();
  await ben.keyboard.type("Bring ");
  await ben.getByRole("button", { name: "Bold" }).click();
  await ben.keyboard.type("spare cells");
  await ben.getByRole("button", { name: "Bold" }).click();
  await ben.keyboard.press("Enter");
  await ben.getByRole("button", { name: "Bulleted list" }).click();
  await ben.keyboard.type("North pier");
  await ben.getByLabel("Priority").selectOption({ label: "High" });
  await ben.getByLabel("Labels (optional)").fill("power field-kit");
  await ben.getByRole("button", { name: "Create item" }).click();

  await expect(ben).toHaveURL(new RegExp(`/items/${ids.projectKey}-1$`));
  await expect(heading(ben)).toHaveText("Replace the tide gauge batteries");
  const description = ben.getByLabel("Item description");
  await expect(description.locator("strong")).toHaveText("spare cells");
  await expect(description.locator("li")).toHaveText("North pier");
  const details = ben.getByRole("complementary", { name: "Details" });
  // The reporter, outside the watcher names (Phase 13).
  await expect(details.locator("span").getByText("Ben Bauer", { exact: true })).toBeVisible();
  await expect(details.getByText("field-kit")).toBeVisible();
  await ben.getByRole("tab", { name: "History" }).click();
  await expect(ben.getByText("created the item")).toBeVisible();

  await ben.getByRole("link", { name: "Create subtask" }).click();
  await expect(heading(ben)).toHaveText(`Create a subtask of ${ids.projectKey}-1`);
  await ben.getByLabel("Summary").fill("Order the cells");
  await ben.getByRole("button", { name: "Create subtask" }).click();
  await expect(ben).toHaveURL(new RegExp(`/items/${ids.projectKey}-2$`));
  await ben.getByRole("navigation", { name: "Where this item is" }).getByRole("link", { name: `${ids.projectKey}-1` }).click();
  await expect(ben.getByRole("list", { name: "Subtasks" })).toContainText("Order the cells");

  // An address in lower case leads to the item.
  await ben.goto(`/items/${ids.projectKey.toLowerCase()}-1`);
  await expect(ben).toHaveURL(new RegExp(`/items/${ids.projectKey}-1$`));
});

test("two browsers on one item see each other's changes within two seconds (2.9, D19)", async () => {
  const item = `/items/${ids.projectKey}-1`;
  await openLive(ben, item);
  await openLive(cara, item);

  await ben.getByRole("button", { name: "Edit summary" }).click();
  await ben.getByLabel("Summary").fill("Replace the gauge batteries");
  await ben.getByRole("button", { name: "Save", exact: true }).click();
  await expect(heading(ben)).toHaveText("Replace the gauge batteries");
  await expect(heading(cara)).toHaveText("Replace the gauge batteries", LIVE);

  await cara.getByLabel("Priority").selectOption({ label: "Highest" });
  await expect(ben.getByLabel("Priority").locator("option:checked")).toHaveText("Highest", LIVE);
});

test("a conflicting edit to the same field is refused with the current value (2.9, D15)", async () => {
  await cara.getByRole("button", { name: "Edit summary" }).click();
  await cara.getByLabel("Summary").fill("Cara's wording");

  await ben.getByRole("button", { name: "Edit summary" }).click();
  await ben.getByLabel("Summary").fill("Ben's wording");
  await ben.getByRole("button", { name: "Save", exact: true }).click();
  await expect(heading(ben)).toHaveText("Ben's wording");

  // Cara's words are kept and marked, not overwritten (D19).
  await expect(cara.getByText("Changed by someone else")).toBeVisible(LIVE);
  await expect(cara.getByLabel("Summary")).toHaveValue("Cara's wording");
  await cara.getByRole("button", { name: "Save", exact: true }).click();
  await expect(cara.getByText("Someone else changed this field")).toBeVisible();
  await cara.getByRole("button", { name: "Cancel" }).click();
  await expect(heading(cara)).toHaveText("Ben's wording");

  // Different fields don't conflict.
  await ben.getByRole("button", { name: "Edit due date" }).click();
  await ben.getByLabel("Due date").fill("2027-03-01");
  await ben.getByRole("button", { name: "Save", exact: true }).click();
  await expect(
    cara.getByRole("complementary", { name: "Details" }).getByText("1 Mar 2027"),
  ).toBeVisible(LIVE);
});

test("pasting HTML with a script keeps only the text (D14)", async () => {
  await ben.getByRole("button", { name: "Edit description" }).click();
  const editor = ben.getByRole("textbox", { name: "Description" });
  await editor.click();
  await ben.keyboard.press("Control+End");
  await editor.evaluate((element) => {
    const data = new DataTransfer();
    data.setData(
      "text/html",
      '<p>Pasted text<script>window.pwned = 1</script></p><img src="x" onerror="window.pwned = 2"><a href="javascript:window.pwned = 3">bad link</a><iframe src="https://example.com"></iframe>',
    );
    data.setData("text/plain", "Pasted text");
    element.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
    );
  });
  await ben.getByRole("button", { name: "Save", exact: true }).click();

  for (const page of [ben, cara]) {
    const description = page.getByLabel("Item description");
    await expect(description).toContainText("Pasted text", LIVE);
    await expect(description).toContainText("bad link");
    await expect(description.locator("script, img, iframe, a[href^='javascript']")).toHaveCount(0);
    expect(await page.evaluate(() => (window as { pwned?: number }).pwned)).toBeUndefined();
  }
});

test("restricting an item removes it from another member's list and screen (12.5)", async ({ browser }) => {
  const list = await (await browser.newContext({ storageState: await cara.context().storageState() })).newPage();
  await openLive(list, `/projects/${ids.projectKey}/items`);
  await expect(list.getByRole("link", { name: `${ids.projectKey}-1` })).toBeVisible();
  await openLive(cara, `/items/${ids.projectKey}-1`);

  await ben.getByText("Who can see this item").click();
  await ben.getByRole("button", { name: "Restrict this item" }).click();
  await expect(ben.getByText(/^Restricted by Ben Bauer on/)).toBeVisible();
  await expect(ben.getByText("Restricted", { exact: true })).toBeVisible();

  await expect(list.getByRole("link", { name: `${ids.projectKey}-1` })).toHaveCount(0, LIVE);
  await expect(list.getByRole("link", { name: `${ids.projectKey}-2` })).toHaveCount(0);
  await expect(heading(cara)).toHaveText("Item not found", LIVE);
  await list.context().close();
});

test("a member asks for access; the admin sees the request and the restricter grants it (12.7)", async () => {
  await cara.goto(`/items/${ids.projectKey}-1`);
  await cara.getByLabel("Note (optional)").fill("I fit the batteries.");
  await cara.getByRole("button", { name: "Request access" }).click();
  await expect(cara.getByText("the people who manage access have been asked")).toBeVisible();
  // A missing item gives the same answer.
  await cara.goto(`/items/${ids.projectKey}-404`);
  await cara.getByRole("button", { name: "Request access" }).click();
  await expect(cara.getByText("the people who manage access have been asked")).toBeVisible();

  await ada.goto(`/projects/${ids.projectKey}/settings/requests`);
  const request = ada.getByRole("listitem", { name: `Request: Cara Castillo, ${ids.projectKey}-1` });
  await expect(request).toContainText("I fit the batteries.");
  await expect(request).toContainText("Restricted item");
  // The admin isn't in the restriction, so the summary isn't shown.
  await expect(request).not.toContainText("gauge");
  await expect(ada.getByRole("link", { name: /Requests/ })).toContainText("1");
  await ada.goto(`/projects/${ids.projectKey}/settings/restricted`);
  await expect(ada.getByRole("listitem", { name: `Restricted: ${ids.projectKey}-1` })).toBeVisible();
  await expect(ada.getByText("gauge")).toHaveCount(0);

  await ben.goto(`/items/${ids.projectKey}-1`);
  await ben.getByRole("button", { name: "Add to restriction" }).click();
  // The answered request leaves the screen, and Cara is in the restriction.
  await expect(ben.getByRole("list", { name: "Access requests" })).toHaveCount(0);
  await expect(
    ben.getByRole("list", { name: "People who can see this item" }).getByText("Cara Castillo"),
  ).toBeVisible();
  await cara.goto(`/items/${ids.projectKey}-1`);
  await expect(heading(cara)).toHaveText("Ben's wording");
});

test("removal from the SBU closes the open stream (12.8, D18)", async () => {
  await openLive(cara, `/projects/${ids.projectKey}/items`);
  await ada.goto(`/sbus/${ids.sbuId}`);
  await ada
    .getByRole("listitem", { name: "Cara Castillo" })
    .getByRole("link", { name: "Review access or remove" })
    .click();
  await ada.getByRole("button", { name: "Remove from SBU" }).click();
  await expect(ada.getByText("Removed from the SBU.")).toBeVisible();

  // The stream is told access ended, and the screen read again finds nothing.
  await expect(cara.getByText("This page could not be found.").first()).toBeVisible({ timeout: 5_000 });
  expect((await cara.goto(`/items/${ids.projectKey}-1`))!.status()).toBe(404);
});
