import { execFileSync } from "node:child_process";

import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type Page } from "@playwright/test";

import { testWebProcessEnv } from "../../src/config/tooling-env";
import { makePdf, PNG } from "../helpers/sample-files";

// Files and attachments (area 10, Phase 11): the create form, the item's list, previews, images in
// text, removal, and the address that hides what someone can't see.

const PASSWORD = "correct horse battery";
const ADMIN = "ada.files@example.com";
const FIRST = "ben.files@example.com";
const SECOND = "cara.files@example.com";
const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
/** Live changes reach another browser within this (Phase 5 Tests). */
const LIVE = { timeout: 2_000 };

test.describe.configure({ mode: "serial", retries: 0 });

let admin: Page;
let first: Page;
let second: Page;
let projectKey: string;
let itemUrl: string;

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
  expect(results.violations.map((violation) => `${label}: ${violation.id} (${violation.help})`)).toEqual([]);
}

const attachments = (page: Page) => page.getByRole("list", { name: "Attachments" });
const textFile = (name: string, text: string) => ({ name, mimeType: "text/plain", buffer: Buffer.from(text) });

test.beforeAll(async ({ browser }) => {
  const output = execFileSync(
    process.execPath,
    ["node_modules/tsx/dist/cli.mjs", "tests/helpers/item-accounts.ts", ADMIN, FIRST, SECOND, PASSWORD, "FIL", "File Desk", "kanban"],
    { env: testWebProcessEnv("dev"), encoding: "utf8" },
  );
  projectKey = (JSON.parse(output.trim().split("\n").at(-1)!) as { projectKey: string }).projectKey;
  admin = await signIn(browser, ADMIN);
  first = await signIn(browser, FIRST);
  second = await signIn(browser, SECOND);
});

test("files chosen on the create form are attached to the new item (D18)", async () => {
  await first.goto(`/projects/${projectKey}/items/new`);
  await first.getByLabel("Type").selectOption({ label: "Task" });
  await first.getByLabel("Summary").fill("Check the pump logs");
  const chooser = first.getByLabel("Attachments (optional)");
  await chooser.setInputFiles([textFile("pump-log.txt", "Pump 3 stopped at 04:10.\n"), textFile("spare.txt", "x")]);
  const chosen = first.getByRole("list", { name: "Files to attach" });
  await expect(chosen.getByRole("listitem")).toHaveCount(2);
  await first.getByRole("button", { name: "Don't attach spare.txt" }).click();
  await expect(chosen.getByRole("listitem")).toHaveCount(1);
  await expectAccessible(first, "create form with a file");
  await first.getByRole("button", { name: "Create item" }).click();
  await first.waitForURL(/\/items\/FIL-\d+$/);
  itemUrl = new URL(first.url()).pathname;

  await expect(attachments(first).getByRole("listitem")).toHaveCount(1);
  await expect(attachments(first)).toContainText("pump-log.txt");
  await second.goto(itemUrl);
  await expect(attachments(second)).toContainText("pump-log.txt");
  await expect(attachments(second)).not.toContainText("spare.txt");
});

test("attaching on the item shows to others live, and a text file previews as text (D16, D19)", async () => {
  await openLive(second, itemUrl);
  await first.getByLabel("Attach files").setInputFiles([textFile("notes.txt", "<script>window.pwned = 1</script>")]);
  await expect(first.getByRole("status").filter({ hasText: "1 file attached." })).toBeVisible();
  await expect(attachments(second)).toContainText("notes.txt", LIVE);

  await second.getByRole("button", { name: "Open notes.txt" }).click();
  const dialog = second.getByRole("dialog", { name: /notes\.txt/ });
  await expect(dialog.getByLabel("The file's text")).toHaveText("<script>window.pwned = 1</script>");
  expect(await second.evaluate(() => (window as { pwned?: number }).pwned)).toBeUndefined();
  await expect(dialog.getByRole("link", { name: "Download" })).toHaveAttribute("href", /\?download$/);
  await expectAccessible(second, "preview");
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toBeHidden();
});

test("images and PDFs preview in the page; a PDF is drawn as pictures (D19)", async () => {
  await first.getByLabel("Attach files").setInputFiles([
    { name: "gauge.png", mimeType: "image/png", buffer: PNG },
    { name: "manual.pdf", mimeType: "application/pdf", buffer: makePdf("First page", "Second page") },
  ]);
  await expect(first.getByRole("status").filter({ hasText: "2 files attached." })).toBeVisible();

  await first.getByRole("button", { name: "Open gauge.png" }).click();
  const picture = first.getByRole("dialog", { name: /gauge\.png/ }).getByRole("img", { name: "gauge.png" });
  await expect(picture).toBeVisible();
  await expect.poll(() => picture.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(1);
  await first.getByRole("dialog").getByRole("button", { name: "Close" }).click();

  await first.getByRole("button", { name: "Open manual.pdf" }).click();
  const dialog = first.getByRole("dialog", { name: /manual\.pdf/ });
  await expect(dialog.getByRole("status")).toHaveText("Page 1 of 2");
  await expect(dialog.locator("canvas[data-page='1']")).toBeAttached();
  await dialog.getByRole("button", { name: "Next page" }).click();
  await expect(dialog.locator("canvas[data-page='2']")).toBeAttached();
  await expectAccessible(first, "PDF preview");
  await dialog.getByRole("button", { name: "Close" }).click();
});

test("a pasted image goes in the text, with alt text, and shows to others (D13, D17)", async () => {
  await first.getByRole("button", { name: "Edit description" }).click();
  const editor = first.getByRole("textbox", { name: "Description" });
  await editor.click();
  await editor.evaluate((element, base64) => {
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    const data = new DataTransfer();
    data.items.add(new File([bytes], "image.png", { type: "image/png" }));
    element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, PNG.toString("base64"));
  await expect(first.getByRole("status").filter({ hasText: "Image added." })).toBeVisible();
  // The sample is one pixel, so the image is selected by its hint.
  await editor.getByText("No alt text yet. Select the image to add it.").click();
  await first.getByRole("group", { name: "Image" }).getByLabel("Alt text").fill("Pump 3 gauge");
  await first.getByRole("button", { name: "Save", exact: true }).click();

  for (const page of [first, second]) {
    const description = page.getByLabel("Item description");
    await expect(description.getByRole("img", { name: "Pump 3 gauge" })).toBeVisible(LIVE);
    await expect(attachments(page)).toContainText(/pasted-image-\d{8}-\d{6}\.png/);
  }
});

for (const mode of ["light", "dark"] as const) {
  test(`the item's files pass accessibility checks in ${mode} mode`, async () => {
    await second.emulateMedia({ colorScheme: mode, reducedMotion: "reduce" });
    await second.goto(itemUrl);
    await expect(attachments(second)).toBeVisible();
    await expectAccessible(second, `attachments, ${mode}`);
    await second.emulateMedia({ colorScheme: "light" });
  });
}

test("on a phone, the attachments list reflows at 320 px", async ({ browser }) => {
  const phone = await signIn(browser, FIRST, { width: 320, height: 700 });
  await phone.goto(itemUrl);
  await expect(attachments(phone)).toBeVisible();
  expect(await phone.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await expectAccessible(phone, "attachments at 320 px");
});

test("removing an image warns that the text shows it, and the text then says so (D14, D23)", async () => {
  await first.goto(itemUrl);
  const pasted = attachments(first).getByRole("listitem").filter({ hasText: /pasted-image-/ });
  await pasted.getByRole("button", { name: /^Remove / }).click();
  await expect(pasted.getByRole("alert")).toContainText("It is shown in this item's text");
  await pasted.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(first.getByRole("status").filter({ hasText: /was removed\.$/ })).toBeVisible();
  await expect(attachments(first).getByRole("listitem")).toHaveCount(4);
  await expect(first.getByLabel("Item description")).toContainText("This image was removed, or you can no longer see it.");
});

test("others can remove only their own; an admin can remove any (D12)", async () => {
  await second.goto(itemUrl);
  await expect(second.getByRole("button", { name: "Remove notes.txt" })).toHaveCount(0);
  await admin.goto(itemUrl);
  await admin.getByRole("button", { name: "Remove notes.txt" }).click();
  await admin.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(attachments(admin)).not.toContainText("notes.txt");
});

test("an image pasted while writing a new item is attached when it is created (D18)", async () => {
  await first.goto(`/projects/${projectKey}/items/new`);
  await first.getByLabel("Type").selectOption({ label: "Task" });
  await first.getByLabel("Summary").fill("Photograph the new gauge");
  const editor = first.getByRole("textbox", { name: "Description" });
  await editor.click();
  await editor.evaluate((element, base64) => {
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    const data = new DataTransfer();
    data.items.add(new File([bytes], "image.png", { type: "image/png" }));
    element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, PNG.toString("base64"));
  await expect(first.getByRole("status").filter({ hasText: "Image added." })).toBeVisible();
  await first.getByRole("button", { name: "Create item" }).click();
  await first.waitForURL(/\/items\/FIL-\d+$/);

  await second.goto(new URL(first.url()).pathname);
  await expect(attachments(second)).toContainText(/pasted-image-\d{8}-\d{6}\.png/);
  const image = second.getByLabel("Item description").locator("img");
  await expect(image).toBeVisible();
  // Loaded as it comes into view.
  await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBe(1);
});

test("an attachment's address looks the same hidden or missing, and never serves a page (D20, D21)", async ({
  browser,
}) => {
  await first.goto(itemUrl);
  const id = await first.getByRole("link", { name: "Download pump-log.txt" }).getAttribute("href");
  const own = await first.request.get(id!);
  expect(own.status()).toBe(200);
  expect(own.headers()["content-security-policy"]).toContain("sandbox");
  expect(own.headers()["x-content-type-options"]).toBe("nosniff");
  expect(own.headers()["content-disposition"]).toMatch(/^attachment;/);

  const outsider = await (await browser.newContext()).newPage();
  const signedOut = await outsider.request.get(id!, { maxRedirects: 0 });
  expect(signedOut.status()).not.toBe(200);
  const missing = await first.request.get("/api/attachments/00000000-0000-4000-8000-000000000000");
  const malformed = await first.request.get("/api/attachments/not-an-id");
  expect(missing.status()).toBe(404);
  expect(malformed.status()).toBe(404);
  // The same answer, but for each request's own ID.
  const withoutId = async (response: typeof missing) => {
    const { error } = (await response.json()) as { error: Record<string, unknown> };
    return { ...error, requestId: undefined };
  };
  expect(await withoutId(malformed)).toEqual(await withoutId(missing));
  expect(await withoutId(missing)).toEqual({ code: "not_found", message: "Not found or no access.", requestId: undefined });
});
