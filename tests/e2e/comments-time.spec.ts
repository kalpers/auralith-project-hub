import { execFileSync } from "node:child_process";

import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type Page } from "@playwright/test";

import { testWebProcessEnv } from "../../src/config/tooling-env";
import { PNG } from "../helpers/sample-files";

// Comments, activity and time tracking (area 9, Phase 12): threads, edits, deletes, reactions,
// mentions and images in comments, the activity tabs, logging and correcting work, and the time
// summary.

const PASSWORD = "correct horse battery";
const ADMIN = "ada.talk@example.com";
const FIRST = "ben.talk@example.com";
const SECOND = "cara.talk@example.com";
const VIEWER = "dev.talk@example.com";
const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
/** Live changes reach another browser within this (Phase 5 Tests). */
const LIVE = { timeout: 2_000 };
/**
 * A person's own page after saving. On `next dev` a save renders the item page twice (the form's
 * refresh and the live event) while the other browser renders it too, which can pass 5 seconds.
 */
const SAVED = { timeout: 10_000 };

test.describe.configure({ mode: "serial", retries: 0 });

let admin: Page;
let first: Page;
let second: Page;
let viewer: Page;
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

const run = (script: string, ...args: string[]) =>
  execFileSync(process.execPath, ["node_modules/tsx/dist/cli.mjs", script, ...args], {
    env: testWebProcessEnv("dev"),
    encoding: "utf8",
  });

const comments = (page: Page) => page.getByRole("list", { name: "Comments" });
const newComment = (page: Page) => page.getByRole("textbox", { name: "New comment" });
const timeBlock = (page: Page) => page.getByRole("region", { name: "Time tracking" });
const workLog = (page: Page) => page.getByRole("list", { name: "Work log" });
const tab = (page: Page, name: string) => page.getByRole("tablist", { name: "Activity" }).getByRole("tab", { name });

async function writeComment(page: Page, text: string) {
  await newComment(page).click();
  await newComment(page).pressSequentially(text);
  await page.getByRole("button", { name: "Comment", exact: true }).click();
}

test.beforeAll(async ({ browser }) => {
  // Two helper scripts, four sign-ins and a new item: more than 30 seconds on a cold `next dev`.
  test.setTimeout(120_000);
  const output = run("tests/helpers/item-accounts.ts", ADMIN, FIRST, SECOND, PASSWORD, "TLK", "Talk Desk");
  projectKey = (JSON.parse(output.trim().split("\n").at(-1)!) as { projectKey: string }).projectKey;
  run("tests/helpers/comment-viewer.ts", VIEWER, "Dev Diaz", PASSWORD, projectKey);
  admin = await signIn(browser, ADMIN);
  first = await signIn(browser, FIRST);
  second = await signIn(browser, SECOND);
  viewer = await signIn(browser, VIEWER);

  await first.goto(`/projects/${projectKey}/items/new`);
  await first.getByLabel("Type").selectOption({ label: "Task" });
  await first.getByLabel("Summary").fill("Replace the pump seals");
  await first.getByRole("button", { name: "Create item" }).click();
  await first.waitForURL(/\/items\/TLK-\d+$/);
  itemUrl = new URL(first.url()).pathname;
});

test("a comment with a mention reaches another browser, whose half-written comment stays (9.1, 9.3, D20)", async () => {
  await openLive(first, itemUrl);
  await openLive(second, itemUrl);
  await expect(tab(first, "Comments")).toHaveAttribute("aria-selected", "true");
  await newComment(second).click();
  await newComment(second).pressSequentially("Half written");

  await newComment(first).click();
  await newComment(first).pressSequentially("Seals are in, @Car");
  await first.getByRole("listbox", { name: "People to mention" }).getByRole("option", { name: "Cara Castillo" }).click();
  await newComment(first).pressSequentially("please check them.");
  await first.getByRole("button", { name: "Comment", exact: true }).click();

  const fromBen = (page: Page) => comments(page).getByRole("article", { name: "Comment by Ben Bauer" });
  await expect(fromBen(first)).toContainText("Seals are in, @Cara Castillo please check them.");
  await expect(fromBen(second)).toContainText("@Cara Castillo", LIVE);
  await expect(newComment(second)).toHaveText("Half written");
  await expect(newComment(first)).toHaveText("");

  await newComment(second).pressSequentially(", and done.");
  await second.getByRole("button", { name: "Comment", exact: true }).click();
  await expect(comments(second).getByRole("article", { name: "Comment by Cara Castillo" })).toContainText(
    "Half written, and done.",
    SAVED,
  );
  await expect(comments(first).getByRole("article", { name: "Comment by Cara Castillo" })).toContainText(
    "Half written, and done.",
    LIVE,
  );
  // Newest first.
  await expect(comments(first).locator(":scope > li").first()).toContainText("Cara Castillo");
  await expectAccessible(first, "comments");
});

test("replies stay in one thread; a reply to a reply mentions its author; edits are marked (9.1, D2, D3)", async () => {
  const thread = comments(second).locator(":scope > li").filter({ hasText: "Seals are in" });
  await thread.getByRole("button", { name: "Reply", exact: true }).first().click();
  const reply = second.getByRole("textbox", { name: "Reply to Ben Bauer" });
  await reply.click();
  await reply.pressSequentially("Two of them leak.");
  await second.getByRole("button", { name: "Reply", exact: true }).last().click();
  const replies = (page: Page) => page.getByRole("list", { name: "Replies to Ben Bauer" });
  await expect(replies(second)).toContainText("Two of them leak.");
  await expect(replies(first)).toContainText("Two of them leak.", LIVE);

  // Ben answers Cara's reply: it goes in the same thread and starts by mentioning her.
  await replies(first).getByRole("button", { name: "Reply", exact: true }).click();
  const answer = first.getByRole("textbox", { name: "Reply to Ben Bauer" });
  await expect(answer).toContainText("@Cara Castillo");
  await answer.press("End");
  await answer.pressSequentially("I'll swap them.");
  await first.getByRole("button", { name: "Reply", exact: true }).last().click();
  await expect(replies(first).getByRole("article")).toHaveCount(2);
  await expect(replies(first).getByRole("article").last()).toContainText("@Cara Castillo I'll swap them.");

  // Ben edits his comment; it is marked edited. Cara can't edit it.
  await first.getByRole("button", { name: "Edit comment by Ben Bauer" }).first().click();
  const editor = first.getByRole("textbox", { name: "Edit comment" });
  await editor.press("ControlOrMeta+End");
  await editor.pressSequentially(" Thanks.");
  await first.getByRole("button", { name: "Save", exact: true }).click();
  await expect(comments(first).getByText("Edited")).toHaveCount(1);
  await expect(comments(second).getByText(/please check them\. Thanks\./)).toBeVisible(LIVE);
  await expect(second.getByRole("button", { name: "Edit comment by Ben Bauer" })).toHaveCount(0);
});

test("reactions toggle and show who reacted (9.1, D7)", async () => {
  const bens = (page: Page) => comments(page).getByRole("article", { name: "Comment by Ben Bauer" }).first();
  await bens(second).getByRole("button", { name: "React to comment by Ben Bauer" }).click();
  await second.getByRole("group", { name: "Choose a reaction" }).getByRole("button", { name: "React with 👍" }).click();
  const thumbs = (page: Page) => bens(page).getByRole("button", { name: /^👍 1, from Cara Castillo$/ });
  await expect(thumbs(second)).toHaveAttribute("aria-pressed", "true");
  await expect(thumbs(first)).toHaveAttribute("aria-pressed", "false", LIVE);

  await thumbs(second).click();
  await expect(bens(second).getByRole("button", { name: /^👍/ })).toHaveCount(0);
});

test("an image goes in a comment (9.1, D1)", async () => {
  await newComment(first).click();
  await newComment(first).pressSequentially("Photo of the seal:");
  await newComment(first).evaluate((element, base64) => {
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    const data = new DataTransfer();
    data.items.add(new File([bytes], "seal.png", { type: "image/png" }));
    element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, PNG.toString("base64"));
  await expect(first.getByRole("status").filter({ hasText: "Image added." })).toBeVisible();
  await first.getByRole("button", { name: "Comment", exact: true }).click();
  // The 2-second live limit is checked above; a comment with an image takes longer on `next dev` (Phase 11).
  for (const page of [first, second]) {
    const photo = comments(page).getByRole("article").filter({ hasText: "Photo of the seal:" });
    await expect(photo.locator("img")).toHaveJSProperty("naturalWidth", 1, SAVED);
  }
});

test("the author deletes their comment; its replies stay. A project admin deletes anyone's (D4, D5)", async () => {
  const photo = comments(first).locator(":scope > li").filter({ hasText: "Photo of the seal:" });
  await photo.getByRole("button", { name: "Delete comment by Ben Bauer" }).click();
  const confirm = first.getByRole("alertdialog", { name: "Delete this comment?" });
  await expect(confirm).toBeVisible();
  await confirm.getByRole("button", { name: "Delete comment" }).click();
  // It has no replies, so it goes.
  await expect(comments(first).getByText("Photo of the seal:")).toHaveCount(0);

  // Deleting the thread's top comment leaves its replies under a marker.
  const thread = comments(first).locator(":scope > li").filter({ hasText: "Seals are in" });
  await thread.getByRole("button", { name: "Delete comment by Ben Bauer" }).first().click();
  await first.getByRole("alertdialog").getByRole("button", { name: "Delete comment" }).click();
  await expect(comments(first).getByText("This comment was deleted.")).toBeVisible();
  await expect(first.getByRole("list", { name: "Replies to Ben Bauer" })).toContainText("Two of them leak.");

  // Ben can't delete Cara's comment; Ada, a project admin, can.
  await expect(first.getByRole("button", { name: "Delete comment by Cara Castillo" })).toHaveCount(0);
  await openLive(admin, itemUrl);
  const caras = comments(admin).locator(":scope > li").filter({ hasText: "Half written, and done." });
  await caras.getByRole("button", { name: "Delete comment by Cara Castillo" }).click();
  await admin.getByRole("alertdialog").getByRole("button", { name: "Delete comment" }).click();
  await expect(comments(admin).getByText("Half written, and done.")).toHaveCount(0);
  await expect(comments(second).getByText("Half written, and done.")).toHaveCount(0, LIVE);
});

test("the comment order is remembered (D8)", async () => {
  await writeComment(second, "Newer note");
  await expect(comments(second).locator(":scope > li").first()).toContainText("Newer note");
  await second.getByLabel("Show").selectOption("oldest");
  await expect(comments(second).locator(":scope > li").last()).toContainText("Newer note");
  await second.reload();
  await expect(second.getByTestId("live")).toHaveAttribute("data-state", "open");
  await expect(second.getByLabel("Show")).toHaveValue("oldest");
  await expect(comments(second).locator(":scope > li").last()).toContainText("Newer note");
  await second.getByLabel("Show").selectOption("newest");
  await expect(comments(second).locator(":scope > li").first()).toContainText("Newer note");
});

test("a points project's item has its own original estimate, and logging work moves the remaining time (9.5, C2, D16 to D19)", async () => {
  await openLive(first, itemUrl);
  const time = timeBlock(first);
  await expect(time).toContainText("0m logged, no time remaining set, not estimated.");
  await time.getByRole("button", { name: "Edit original estimate" }).click();
  await time.getByLabel("Original estimate").fill("8h");
  await time.getByRole("button", { name: "Save", exact: true }).click();
  await expect(time).toContainText("0m logged, 8h remaining, 8h estimated.");

  const log = async (spent: string, remaining: "Reduce it by the time logged" | "Set it to" | "Leave it", setTo = "") => {
    await time.getByRole("button", { name: "Log work" }).click();
    const form = first.getByRole("form", { name: "Log work" });
    await form.getByLabel("Time spent").fill(spent);
    await form.getByLabel(remaining).check();
    if (setTo) await form.getByRole("textbox", { name: "Remaining time" }).fill(setTo);
    await form.getByLabel("Note (optional)").fill(`Worked ${spent}`);
    await expectAccessible(first, "log work form");
    await form.getByRole("button", { name: "Log work" }).click();
    await expect(form).toHaveCount(0);
  };

  await log("2h", "Reduce it by the time logged");
  await expect(time).toContainText("2h logged, 6h remaining, 8h estimated.");
  await log("1h", "Set it to", "3h");
  await expect(time).toContainText("3h logged, 3h remaining, 8h estimated.");
  await log("30m", "Leave it");
  await expect(time).toContainText("3h 30m logged, 3h remaining, 8h estimated.");
  await expect(timeBlock(second)).toContainText("3h 30m logged", LIVE);

  // Logging past the estimate says by how much.
  await log("6h", "Reduce it by the time logged");
  await expect(time).toContainText("9h 30m logged, 0m remaining, 8h estimated; 1h 30m over the estimate.");
});

test("a points project's create form takes the original estimate (D18)", async () => {
  await first.goto(`/projects/${projectKey}/items/new`);
  await first.getByLabel("Type").selectOption({ label: "Task" });
  await first.getByLabel("Summary").fill("Order spare seals");
  await first.getByLabel("Original estimate (optional)").fill("4h 30m");
  await first.getByRole("button", { name: "Create item" }).click();
  await first.waitForURL(/\/items\/TLK-\d+$/);
  await expect(timeBlock(first)).toContainText("0m logged, 4h 30m remaining, 4h 30m estimated.");
  await openLive(first, itemUrl);
});

test("a work log is corrected or removed by a new entry; the original stays, marked (C4, D15)", async () => {
  await tab(first, "Work log").click();
  await expect(workLog(first).getByRole("article")).toHaveCount(4);
  await workLog(first).getByRole("button", { name: "Correct the work log of 30m by Ben Bauer" }).click();
  const correct = first.getByRole("form", { name: "Correct this work log" });
  await correct.getByLabel("Time spent").fill("45m");
  await correct.getByRole("button", { name: "Save correction" }).click();
  await expect(timeBlock(first)).toContainText("9h 45m logged");
  await expect(workLog(first)).toContainText("Corrected by Ben Bauer");
  await expect(workLog(first).getByRole("button", { name: "Correct the work log of 30m by Ben Bauer" })).toHaveCount(0);

  await workLog(first).getByRole("button", { name: "Correct the work log of 6h by Ben Bauer" }).click();
  await first.getByRole("form", { name: "Correct this work log" }).getByLabel("Remove this entry").check();
  await first.getByRole("button", { name: "Remove entry" }).click();
  await expect(timeBlock(first)).toContainText("3h 45m logged");
  await expect(workLog(first)).toContainText("Removed by Ben Bauer");
  // Cara can't correct Ben's logs.
  await second.reload();
  await expect(second.getByTestId("live")).toHaveAttribute("data-state", "open");
  await tab(second, "Work log").click();
  await expect(workLog(second).getByRole("button", { name: /^Correct the work log/ })).toHaveCount(0);
  await tab(second, "Comments").click();
});

test("the activity tabs show everything together or apart, and the choice stays (9.4, D10)", async () => {
  await tab(first, "History").click();
  await expect(first.getByText(/changed the original estimate/)).toBeVisible();
  await tab(first, "All").click();
  const all = first.getByRole("list", { name: "All activity" });
  await expect(all).toContainText("Newer note");
  await expect(all).toContainText("changed the remaining time");
  await expect(all.getByRole("article", { name: "Work log by Ben Bauer" }).first()).toBeVisible();

  await tab(first, "All").press("ArrowRight");
  await expect(tab(first, "Comments")).toBeFocused();
  await expect(tab(first, "Comments")).toHaveAttribute("aria-selected", "true");
  await tab(first, "Comments").press("End");
  await expect(tab(first, "Work log")).toHaveAttribute("aria-selected", "true");
  await first.reload();
  await expect(first.getByTestId("live")).toHaveAttribute("data-state", "open");
  await expect(tab(first, "Work log")).toHaveAttribute("aria-selected", "true");
  await expectAccessible(first, "work log tab");
  await tab(first, "Comments").click();
});

test("a Viewer given comment may comment but not log work (9.1, 9.5)", async () => {
  await openLive(viewer, itemUrl);
  await writeComment(viewer, "Viewer question");
  await expect(comments(viewer).getByRole("article", { name: "Comment by Dev Diaz" })).toContainText("Viewer question");
  const time = timeBlock(viewer);
  await expect(time).toContainText("3h 45m logged");
  await expect(time.getByRole("button", { name: "Log work" })).toHaveCount(0);
  await expect(time.getByRole("button", { name: "Edit remaining" })).toHaveCount(0);
  await expect(time.getByRole("button", { name: "Edit original estimate" })).toHaveCount(0);
});

for (const mode of ["light", "dark"] as const) {
  test(`comments and time tracking pass the accessibility check, ${mode} mode`, async () => {
    await second.emulateMedia({ colorScheme: mode, reducedMotion: "reduce" });
    await openLive(second, itemUrl);
    await expect(comments(second)).toBeVisible();
    await expectAccessible(second, `item, ${mode}`);
    await tab(second, "All").click();
    await expectAccessible(second, `all activity, ${mode}`);
    await tab(second, "Comments").click();
    await second.emulateMedia({ colorScheme: "light" });
  });
}

test("on a phone, comments and time tracking reflow at 320 px", async ({ browser }) => {
  const phone = await signIn(browser, FIRST, { width: 320, height: 700 });
  await openLive(phone, itemUrl);
  await expect(comments(phone)).toBeVisible();
  await expect(timeBlock(phone)).toBeVisible();
  expect(await phone.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await expectAccessible(phone, "item at 320 px");
});
