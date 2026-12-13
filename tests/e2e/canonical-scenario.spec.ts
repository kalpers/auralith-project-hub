import { execFileSync } from "node:child_process";

import { expect, test, type Browser, type Page } from "@playwright/test";

import { testWebProcessEnv } from "../../src/config/tooling-env";

/**
 * The canonical scenario of `README.md` 10, end to end on the real screens (Phase 21 D1 to D4).
 * Each test is one sentence of the scenario, in order; they share one database and build on each
 * other. Only the accounts and SBU memberships are made by a helper; everything else, from the
 * project to the grants, is done here as a person would.
 */

const PASSWORD = "correct horse battery";
const ORLA = "orla.canon@example.com"; // organization admin, no SBU
const SANA = "sana.canon@example.com"; // admin of Canon North, the lead
const DAN = "dan.canon@example.com"; // developer
const EVE = "eve.canon@example.com"; // developer who loses access
const RAE = "rae.canon@example.com"; // reader in the SBU
const TOM = "tom.canon@example.com"; // admin of Canon South
const KEY = "CANON";
const OTHER_KEY = "PORT";
const PROJECT = "Canon voyage";
const VERSION = "Canon 1.0";
const GROUP = "Bug triage";
const EPIC = `${KEY}-1`;
const REEF = `${KEY}-2`; // Chart the reef: Dan, 3 points
const BUOYS = `${KEY}-3`; // Paint the buoys: Eve, 5 points; later moved to PORT
const FOGHORN = `${KEY}-4`; // Test the foghorn: 2 points
const BUG = `${KEY}-5`; // Leaking hull valve: restricted to the group
const SPRINT = `${KEY} Sprint 1`;
/** Live changes reach another browser within 2 seconds (4.6). */
const LIVE = { timeout: 2_000 };
/** A screen after a save, or the first visit to a screen. */
const SAVED = { timeout: 15_000 };

test.describe.configure({ mode: "serial", retries: 0, timeout: 180_000 });

let ids: { north: string; south: string };
const people = {} as Record<"orla" | "sana" | "dan" | "eve" | "rae" | "tom", Page>;
/** CSP violations and unexpected console errors on any page (D4). */
const consoleProblems: string[] = [];

/** Hidden items answer 404 by design, and the stale tab's live requests are cut off by the test itself. */
function watchConsole(page: Page, who: string, liveCutOff = false) {
  page.on("console", (message) => {
    const text = message.text();
    const expected =
      /Failed to load resource: the server responded with a status of 404/.test(text) ||
      (liveCutOff && /Failed to load resource: net::ERR_FAILED/.test(text));
    if (/Content Security Policy|Refused to (execute|load|apply)/i.test(text)) consoleProblems.push(`${who} ${page.url()}: ${text}`);
    else if (message.type() === "error" && !expected) {
      consoleProblems.push(`${who} ${page.url()}: ${text}`);
    }
  });
  page.on("pageerror", (error) => consoleProblems.push(`${who} ${page.url()}: ${error.message}`));
}

async function signIn(browser: Browser, email: string, who: string) {
  const page = await (await browser.newContext({ viewport: { width: 1600, height: 900 } })).newPage();
  watchConsole(page, who);
  // A cold server may reload the page while it compiles; try again until signed in.
  await expect(async () => {
    await page.goto("/sign-in");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(PASSWORD);
    await page.getByRole("button", { name: "Sign in" }).click({ timeout: 10_000 });
    await expect(page.getByRole("heading", { level: 1, name: /^Welcome, / })).toBeVisible({ timeout: 10_000 });
  }).toPass({ timeout: 90_000 });
  return page;
}

const run = (script: string, ...args: string[]) =>
  execFileSync(process.execPath, ["node_modules/tsx/dist/cli.mjs", script, ...args], {
    env: testWebProcessEnv("dev"),
    encoding: "utf8",
  });
const deliverNotices = () => run("tests/helpers/deliver-notices.ts");

const heading = (page: Page) => page.getByRole("heading", { level: 1 });
const section = (page: Page, title: string) =>
  page.locator("section", { has: page.getByRole("heading", { level: 2, name: title, exact: true }) });
const backlogSection = (page: Page, title: string) =>
  page.locator(`[data-testid="backlog-section"][data-section="${title}"]`);
const backlogRow = (page: Page, itemKey: string) => page.locator(`[data-testid="backlog-row"][data-key="${itemKey}"]`);
const keysIn = (page: Page, title: string) =>
  backlogSection(page, title).getByTestId("backlog-row").evaluateAll((rows) => rows.map((r) => r.getAttribute("data-key")));
const column = (page: Page, name: string) => page.getByRole("region", { name: new RegExp(`^${name}\\s*\\d`) });
const card = (page: Page, itemKey: string) => page.locator(`[data-testid="card"][data-key="${itemKey}"]`);
const results = (page: Page) => page.getByRole("region", { name: "Results" });

async function openLive(page: Page, url: string) {
  await page.goto(url);
  await expect(page.getByTestId("live")).toHaveAttribute("data-state", "open", SAVED);
}

/** Drags a card by its handle with the mouse and drops it at the bottom of a column (Phase 7 D9). */
async function drag(page: Page, itemKey: string, to: string) {
  const from = await page.getByRole("button", { name: `Drag ${itemKey}`, exact: true }).boundingBox();
  const target = await column(page, to).boundingBox();
  if (!from || !target) throw new Error(`Can't drag ${itemKey} to ${to}`);
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 20, from.y + 20, { steps: 5 });
  await page.mouse.move(target.x + target.width / 2, target.y + target.height - 12, { steps: 12 });
  await page.mouse.up();
}

/** Picks a person in a person picker by the start of their name. */
async function pickPerson(page: Page, label: string, name: string) {
  await page.getByRole("combobox", { name: label }).pressSequentially(name.split(" ")[0]);
  await page.getByRole("listbox", { name: `${label}: matches` }).getByRole("option", { name: new RegExp(name) }).click();
}

async function createItem(
  page: Page,
  item: { type: string; summary: string; epic?: string; assignee?: string; points?: string; version?: boolean },
) {
  await page.goto(`/projects/${KEY}/items/new`);
  await page.getByLabel("Type").selectOption({ label: item.type });
  await page.getByLabel("Summary").fill(item.summary);
  if (item.epic) await page.getByLabel("Epic (optional)").selectOption({ label: item.epic });
  if (item.assignee) await pickPerson(page, "Assignee (optional)", item.assignee);
  if (item.version) await page.getByRole("group", { name: "Fix versions (optional)" }).getByLabel(VERSION).check();
  if (item.points) await page.getByLabel("Estimate in story points (optional)").fill(item.points);
  await page.getByRole("button", { name: "Create item" }).click();
  await expect(heading(page)).toHaveText(item.summary, SAVED);
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(300_000);
  const output = run("tests/helpers/scenario-accounts.ts", ORLA, SANA, DAN, EVE, RAE, TOM, PASSWORD);
  ids = JSON.parse(output.trim().split("\n").at(-1)!);
  people.orla = await signIn(browser, ORLA, "Orla");
  people.sana = await signIn(browser, SANA, "Sana");
  people.dan = await signIn(browser, DAN, "Dan");
  people.eve = await signIn(browser, EVE, "Eve");
  people.rae = await signIn(browser, RAE, "Rae");
  people.tom = await signIn(browser, TOM, "Tom");
});

test("1. An SBU admin creates a Scrum project", async () => {
  const { sana, tom } = people;
  await sana.goto(`/sbus/${ids.north}`);
  const create = section(sana, "Create a project");
  await create.getByLabel("Name", { exact: true }).fill(PROJECT);
  await create.getByLabel("Key").fill(KEY);
  await create.getByLabel("Template").selectOption("scrum");
  await create.getByRole("button", { name: "Create project" }).click();
  await expect(sana).toHaveURL(`/projects/${KEY}`, SAVED);
  await expect(heading(sana)).toHaveText(PROJECT);
  await expect(sana.getByText("Scrum")).toBeVisible();

  // Things the later sentences need, also on the screens: a release, a group for the bug, and the
  // project in another SBU that a story moves to.
  await sana.goto(`/projects/${KEY}/releases`);
  await sana.getByLabel("Name").fill(VERSION);
  await sana.getByRole("button", { name: "Create version" }).click();
  await expect(heading(sana)).toHaveText(VERSION, SAVED);

  await sana.goto(`/sbus/${ids.north}`);
  await sana.getByLabel("Group name").fill(GROUP);
  await sana.getByRole("button", { name: "Create group" }).click();
  await expect(sana.getByText("Group created.")).toBeVisible(SAVED);
  await sana.reload();
  await sana.getByRole("link", { name: GROUP }).click();
  await sana.getByRole("button", { name: "Add Dan Ferreira" }).click();
  await expect(section(sana, "Members").getByRole("listitem", { name: "Dan Ferreira" })).toBeVisible(SAVED);
  // The group gets a role on the project, so items can be restricted to it (12.5).
  await sana.goto(`/projects/${KEY}/settings`);
  await sana.getByRole("listitem", { name: `Give a role: ${GROUP}` }).getByRole("button", { name: "Give this role" }).click();
  await expect(sana.getByRole("listitem", { name: `Access: ${GROUP}` })).toBeVisible(SAVED);

  await tom.goto(`/sbus/${ids.south}`);
  const other = section(tom, "Create a project");
  await other.getByLabel("Name", { exact: true }).fill("Port works");
  await other.getByLabel("Key").fill(OTHER_KEY);
  await other.getByLabel("Template").selectOption("scrum");
  await other.getByRole("button", { name: "Create project" }).click();
  await expect(tom).toHaveURL(`/projects/${OTHER_KEY}`, SAVED);
  await tom.goto(`/projects/${OTHER_KEY}/settings?find=Sana`);
  const give = tom.getByRole("listitem", { name: `Give a role: Sana Lindqvist (${SANA})` });
  await give.getByRole("button", { name: "Give this role" }).click();
  await expect(tom.getByRole("listitem", { name: "Access: Sana Lindqvist" })).toBeVisible(SAVED);
});

test("2. A lead adds an epic and stories, ranks the backlog, plans a sprint and starts it", async () => {
  const { sana, dan, rae } = people;
  await createItem(sana, { type: "Epic", summary: "Harbour launch" });
  const epic = `${EPIC}: Harbour launch`;
  await createItem(sana, { type: "Story", summary: "Chart the reef", epic, assignee: "Dan Ferreira", points: "3", version: true });
  await createItem(sana, { type: "Story", summary: "Paint the buoys", epic, assignee: "Eve Okoro", points: "5", version: true });
  await createItem(sana, { type: "Story", summary: "Test the foghorn", epic, points: "2", version: true });
  await createItem(sana, { type: "Bug", summary: "Leaking hull valve", points: "1", version: true });

  // Ranks the backlog: the foghorn test goes first.
  const backlogUrl = `/projects/${KEY}/backlog`;
  await sana.goto(backlogUrl);
  expect(await keysIn(sana, "Backlog")).toEqual([REEF, BUOYS, FOGHORN, BUG]);
  await backlogRow(sana, FOGHORN).getByRole("button", { name: `Move ${FOGHORN}` }).click();
  await sana.getByRole("button", { name: "To the top" }).click();
  await expect.poll(() => keysIn(sana, "Backlog")).toEqual([FOGHORN, REEF, BUOYS, BUG]);
  await expect(sana.getByText(new RegExp(`${FOGHORN} moved`))).toBeAttached(SAVED);

  // Plans a sprint, watched live by a developer.
  await openLive(dan, backlogUrl);
  await sana.reload();
  await sana.getByRole("button", { name: "Create sprint" }).click();
  await expect(backlogSection(sana, SPRINT)).toBeVisible(SAVED);
  await expect(backlogSection(dan, SPRINT)).toBeVisible(LIVE);
  for (const itemKey of [FOGHORN, REEF, BUOYS, BUG]) {
    await backlogRow(sana, itemKey).getByRole("button", { name: `Move ${itemKey}` }).click();
    await sana.getByRole("button", { name: SPRINT, exact: true }).click();
    await expect(sana.getByText(`${itemKey} moved to ${SPRINT}.`)).toBeAttached(SAVED);
  }
  expect(await keysIn(sana, SPRINT)).toEqual([FOGHORN, REEF, BUOYS, BUG]);
  await expect(backlogSection(dan, SPRINT).getByTestId("backlog-row")).toHaveCount(4, LIVE);

  // Starts it.
  await backlogSection(sana, SPRINT).getByRole("button", { name: "Start sprint" }).click();
  const panel = sana.getByRole("group", { name: `Start ${SPRINT}` });
  await panel.getByLabel(/^Goal/).fill("Ready to sail.");
  await panel.getByRole("button", { name: "Start sprint" }).click();
  await expect(backlogSection(sana, SPRINT).getByText("Running")).toBeVisible(SAVED);
  await rae.goto(`/projects/${KEY}/board`);
  await expect(rae.getByRole("region", { name: "Active sprint" })).toContainText("Goal: Ready to sail.");
  await expect(rae.getByTestId("card")).toHaveCount(4);
});

test("3. Two developers on the board drag cards and each sees the other's moves live", async () => {
  const { dan, eve } = people;
  const boardUrl = `/projects/${KEY}/board`;
  await openLive(dan, boardUrl);
  await openLive(eve, boardUrl);
  await drag(dan, REEF, "In progress");
  await expect(column(dan, "In progress").locator(card(dan, REEF))).toBeVisible();
  await expect(column(eve, "In progress").locator(card(eve, REEF))).toBeVisible(LIVE);

  await expect(dan.getByText(`${REEF} moved to In progress.`)).toBeAttached(SAVED);
  await drag(eve, BUOYS, "In progress");
  await expect(column(eve, "In progress").locator(card(eve, BUOYS))).toBeVisible();
  await expect(column(dan, "In progress").locator(card(dan, BUOYS))).toBeVisible(LIVE);
  await expect(eve.getByText(`${BUOYS} moved to In progress.`)).toBeAttached(SAVED);
});

test("4. A move the workflow forbids is refused with the reason", async () => {
  const { sana, dan } = people;
  // The lead requires a due date before review, in the workflow editor (3.3).
  await sana.goto(`/projects/${KEY}/workflow`);
  const intoReview = sana.getByRole("group", { name: "Transition 4" });
  await expect(intoReview.getByRole("combobox", { name: "To", exact: true }).locator("option:checked")).toHaveText("In review");
  await intoReview.getByRole("checkbox", { name: "Due date" }).check();
  await sana.getByRole("button", { name: "Publish" }).click();
  await expect(sana.getByText("Published. Items use the new workflow now.")).toBeVisible(SAVED);

  await openLive(dan, `/projects/${KEY}/board`);
  await drag(dan, REEF, "In review");
  await expect(dan.getByRole("alert").filter({ hasText: "wasn't moved" })).toHaveText(`${REEF} wasn't moved. Fill in due date first.`);
  await expect(column(dan, "In progress").locator(card(dan, REEF))).toBeVisible();
  await expect(column(dan, "In review").getByTestId("card")).toHaveCount(0);
});

test("5. A reader in the SBU finds a story with the filter language and comments; the assignee is notified", async () => {
  const { rae, dan } = people;
  // Notices go to whoever watches when they are made. Commenting makes the reader watch the story,
  // so the earlier moves' notices are made first: otherwise, made late, they reach the reader too
  // and step 6 finds a notice it doesn't expect (a CI run, 2026-12-12).
  deliverNotices();
  const filter = `project = ${KEY} and summary ~ reef and status = "In progress"`;
  await rae.goto(`/search?q=${encodeURIComponent(filter)}`);
  await expect(results(rae).getByRole("link", { name: "Chart the reef" })).toBeVisible(SAVED);
  await expect(rae.getByText("1 item", { exact: true })).toBeVisible();
  // A result opens in the side panel; the reader then opens the item itself.
  await results(rae).getByRole("link", { name: "Chart the reef" }).click();
  await expect(rae.getByRole("complementary", { name: `Item ${REEF}` })).toBeVisible(SAVED);
  await rae.goto(`/items/${REEF}`);
  await expect(heading(rae)).toHaveText("Chart the reef", SAVED);

  const comment = rae.getByRole("textbox", { name: "New comment" });
  await comment.click();
  await comment.pressSequentially("The new soundings are in the shared folder.");
  await rae.getByRole("button", { name: "Comment", exact: true }).click();
  await expect(rae.getByRole("list", { name: "Comments" })).toContainText("The new soundings are in the shared folder.", SAVED);

  deliverNotices();
  await dan.goto("/notifications");
  const notice = dan.getByRole("list", { name: "Unread notifications" }).getByRole("listitem").filter({ hasText: "Rae Whitlock" });
  await expect(notice).toHaveCount(1);
  await expect(notice).toContainText(REEF);
  await expect(notice).toContainText("Chart the reef");
});

test("6. A bug is restricted to a group, and the reader no longer sees it anywhere", async () => {
  test.setTimeout(240_000);
  const { sana, rae } = people;

  // Before: the reader can see the bug, watches it and has a notice about it, and the lead's shared
  // dashboard shows it to them.
  await rae.goto(`/items/${BUG}`);
  await expect(heading(rae)).toHaveText("Leaking hull valve");
  await rae.getByRole("region", { name: "Watching" }).getByRole("button", { name: "Watch" }).click();
  await expect(rae.getByRole("region", { name: "Watching" }).getByRole("button", { name: "Stop watching" })).toBeVisible(SAVED);
  await sana.goto(`/items/${BUG}`);
  const comment = sana.getByRole("textbox", { name: "New comment" });
  await comment.click();
  await comment.pressSequentially("Seal kit ordered.");
  await sana.getByRole("button", { name: "Comment", exact: true }).click();
  await expect(sana.getByRole("list", { name: "Comments" })).toContainText("Seal kit ordered.", SAVED);
  deliverNotices();
  await rae.goto("/notifications?show=all");
  await expect(rae.getByRole("list", { name: "All notifications" })).toContainText(BUG);

  await sana.goto("/dashboards");
  await sana.getByLabel("Name").fill("Voyage board");
  await sana.getByRole("button", { name: "Create dashboard" }).click();
  await expect(heading(sana)).toHaveText("Voyage board", SAVED);
  const dashboardUrl = sana.url().replace(/\?.*$/, "");
  await sana.getByRole("button", { name: "Add gadget" }).click();
  const dialog = sana.getByRole("dialog", { name: "Add a gadget" });
  await dialog.getByRole("radio", { name: /^Filter results/ }).check();
  await dialog.getByRole("combobox", { name: "Items from" }).selectOption({ label: `${PROJECT} (${KEY})` });
  await dialog.getByRole("button", { name: "Add gadget" }).click();
  await expect(dialog).toBeHidden(SAVED);
  await sana.getByRole("group", { name: "Projects" }).getByLabel(`${PROJECT} (${KEY})`).check();
  await sana.getByRole("button", { name: "Save sharing" }).click();
  await expect(sana.getByText("Sharing saved.")).toBeVisible(SAVED);
  const gadget = (page: Page) => page.getByRole("region", { name: `Filter results: ${PROJECT}` });
  await rae.goto(dashboardUrl);
  await expect(gadget(rae)).toContainText("Leaking hull valve", SAVED);

  // The lead restricts the bug to the group, while the reader has the board open.
  await openLive(rae, `/projects/${KEY}/board`);
  await expect(card(rae, BUG)).toBeVisible();
  await sana.goto(`/items/${BUG}`);
  await sana.getByText("Who can see this item").click();
  await sana.getByRole("group", { name: "Groups" }).getByLabel(GROUP).check();
  await sana.getByRole("button", { name: "Restrict this item" }).click();
  await expect(sana.getByText("Restricted", { exact: true })).toBeVisible(SAVED);

  // The board drops the card at once, and its counts leave it out.
  await expect(card(rae, BUG)).toHaveCount(0, LIVE);
  await expect(rae.getByTestId("card")).toHaveCount(3);
  // Someone in the group still sees it.
  await people.dan.goto(`/items/${BUG}`);
  await expect(heading(people.dan)).toHaveText("Leaking hull valve");

  // The item itself: hidden and missing give the same answer.
  const hidden = await rae.goto(`/items/${BUG}`);
  const hiddenText = await heading(rae).textContent();
  const missing = await rae.goto(`/items/${KEY}-999`);
  expect(hidden!.status()).toBe(404);
  expect(missing!.status()).toBe(404);
  expect(await heading(rae).textContent()).toBe(hiddenText);

  // Search, by the filter language and by words.
  await rae.goto(`/search?q=${encodeURIComponent(`project = ${KEY} order by key`)}`);
  await expect(results(rae).getByRole("link", { name: "Chart the reef" })).toBeVisible(SAVED);
  await expect(results(rae).getByText("Leaking hull valve")).toHaveCount(0);
  await expect(results(rae).getByRole("link", { name: BUG })).toHaveCount(0);
  await rae.goto(`/search?q=${encodeURIComponent('text ~ "valve"')}`);
  await expect(rae.getByText("0 items", { exact: true })).toBeVisible(SAVED);

  // The shared dashboard's gadget.
  await rae.goto(dashboardUrl);
  await expect(gadget(rae)).toContainText("Chart the reef", SAVED);
  await expect(rae.getByText("Leaking hull valve")).toHaveCount(0);
  await sana.goto(dashboardUrl);
  await expect(gadget(sana)).toContainText("Leaking hull valve", SAVED);

  // The burndown's count.
  await rae.goto(`/projects/${KEY}/reports/burndown?unit=count`);
  await expect(rae.getByText("At the start: 3 remaining of 3.")).toBeVisible(SAVED);
  await sana.goto(`/projects/${KEY}/reports/burndown?unit=count`);
  await expect(sana.getByText("At the start: 4 remaining of 4.")).toBeVisible(SAVED);

  // Release notes list finished items, so the lead finishes the bug first, on the board.
  await sana.goto(`/projects/${KEY}/board`);
  await sana.getByRole("button", { name: new RegExp(`^Move ${BUG}, now `) }).click();
  await sana.getByRole("button", { name: /^Move to Done/ }).click();
  await expect(sana.getByText(`${BUG} moved to Done.`)).toBeAttached(SAVED);
  await rae.goto(`/projects/${KEY}/releases`);
  await rae.getByRole("link", { name: VERSION }).click();
  await expect(heading(rae)).toHaveText(VERSION, SAVED);
  await expect(section(rae, "Release notes")).toContainText("No finished items yet.");
  await expect(rae.getByRole("list", { name: "Items in this version" })).toContainText("Chart the reef");
  await expect(rae.getByText("Leaking hull valve")).toHaveCount(0);
  await sana.goto(rae.url());
  await expect(section(sana, "Release notes")).toContainText("Leaking hull valve", SAVED);

  // Notifications: the notice about the bug is gone.
  // It was the reader's only one, so the list is now empty, and the bell counts nothing.
  await rae.goto("/notifications?show=all");
  await expect(heading(rae)).toHaveText("Notifications", SAVED);
  // The bug first, so a failure tells a leak apart from some other notice.
  await expect(rae.getByRole("main")).not.toContainText(BUG);
  await expect(rae.getByRole("main")).not.toContainText("Leaking hull valve");
  await expect(rae.getByRole("list", { name: "All notifications" })).toHaveCount(0);
  await expect(rae.getByRole("banner").getByRole("link", { name: /^Notifications/ })).toHaveAccessibleName("Notifications");

  // CSV export of the project's list.
  const exportUrl = `/api/export?project=${KEY}&columns=key,summary`;
  const readerCsv = await (await rae.request.get(exportUrl)).text();
  expect(readerCsv).toContain(REEF);
  expect(readerCsv).not.toContain(BUG);
  expect(readerCsv).not.toContain("Leaking hull valve");
  const leadCsv = await (await sana.request.get(exportUrl)).text();
  expect(leadCsv).toContain("Leaking hull valve");
});

test("7. A developer loses access mid-sprint; their board stops updating and their next change is refused", async () => {
  const { sana, dan, eve } = people;
  await openLive(eve, `/projects/${KEY}/board`);
  // A second tab on an item, with its live updates cut off, as a stale screen would be.
  const stale = await eve.context().newPage();
  watchConsole(stale, "Eve (stale tab)", true);
  await stale.route("**/api/live**", (route) => route.abort());
  await stale.goto(`/items/${BUOYS}`);
  await expect(heading(stale)).toHaveText("Paint the buoys");

  await sana.goto(`/sbus/${ids.north}`);
  await sana.getByRole("listitem", { name: "Eve Okoro" }).getByRole("link", { name: "Review access or remove" }).click();
  await expect(heading(sana)).toHaveText("Eve Okoro", SAVED);
  await sana.getByRole("button", { name: "Remove from SBU" }).click();
  await expect(sana.getByText("Removed from the SBU.")).toBeVisible(SAVED);

  // The board's stream is closed, and the board no longer shows the project.
  await expect(eve.getByText("This page could not be found.").first()).toBeVisible({ timeout: 5_000 });
  await expect(eve.getByTestId("card")).toHaveCount(0);
  // A move by someone else doesn't reach it.
  await openLive(dan, `/projects/${KEY}/board`);
  await drag(dan, FOGHORN, "In progress");
  await expect(dan.getByText(`${FOGHORN} moved to In progress.`)).toBeAttached(SAVED);
  await expect(eve.getByTestId("card")).toHaveCount(0);

  // The stale tab's next change is refused, exactly as for a missing item.
  await stale.getByRole("button", { name: "Status: In progress. Change status" }).click();
  await stale.getByRole("button", { name: /^Move to Selected/ }).click();
  await expect(stale.getByRole("alert").filter({ hasText: "Not found or no access." })).toBeVisible(SAVED);
  await sana.goto(`/items/${BUOYS}`);
  await expect(
    sana.getByRole("complementary", { name: "Details" }).getByRole("button", { name: "Status: In progress. Change status" }),
  ).toBeVisible(SAVED);
  await stale.close();
});

test("8. The sprint completes, unfinished items return to the backlog, and burndown and velocity show it", async () => {
  const { sana, dan } = people;
  await dan.goto(`/projects/${KEY}/board`);
  await dan.getByRole("button", { name: new RegExp(`^Move ${REEF}, now `) }).click();
  await dan.getByRole("button", { name: /^Move to Done/ }).click();
  await expect(dan.getByText(`${REEF} moved to Done.`)).toBeAttached(SAVED);

  await sana.goto(`/projects/${KEY}/board`);
  const header = sana.getByRole("region", { name: "Active sprint" });
  await header.getByRole("button", { name: "Complete sprint" }).click();
  // The lead sees the restricted bug, which they finished.
  await expect(header).toContainText("2 items done, 2 items not done.");
  await header.getByLabel("The backlog").check();
  await header.getByRole("button", { name: "Complete sprint" }).click();
  await expect(sana.getByText("No sprint is running, so the board is empty.")).toBeVisible(SAVED);

  await sana.goto(`/projects/${KEY}/backlog`);
  expect((await keysIn(sana, "Backlog")).sort()).toEqual([BUOYS, FOGHORN].sort());
  await expect(backlogSection(sana, SPRINT)).toHaveCount(0);

  // Velocity: 11 points committed, 4 completed (the reef chart and the bug).
  await sana.goto(`/projects/${KEY}/reports/velocity`);
  await expect(sana.getByTestId("velocity-average")).toHaveText("4", SAVED);
  await sana.getByRole("button", { name: "Show as table" }).click();
  const row = sana.getByRole("table").getByRole("row", { name: new RegExp(SPRINT) });
  await expect(row).toContainText("11");
  await expect(row).toContainText("4");
  // The burndown of the completed sprint: 11 points at the start, 4 burned, 7 left.
  await sana.goto(`/projects/${KEY}/reports/burndown`);
  await expect(sana.getByText("At the start: 11 remaining of 11.")).toBeVisible(SAVED);
  await expect(sana.getByRole("img", { name: new RegExp(`${SPRINT}: remaining story points`) })).toBeVisible();
  await sana.getByRole("button", { name: "Show as table" }).click();
  await expect(sana.getByRole("table")).toContainText("7");
  // The reader's velocity leaves out the bug they can't view.
  await people.rae.goto(`/projects/${KEY}/reports/velocity`);
  await expect(people.rae.getByTestId("velocity-average")).toHaveText("3", SAVED);
});

test("9. A story moves to a project in another SBU, gets a new key, and its old key redirects", async () => {
  const { sana, rae } = people;
  await sana.goto(`/items/${BUOYS}/move?to=${OTHER_KEY}`);
  await expect(sana.getByRole("list", { name: "What changes" })).toBeVisible(SAVED);
  await sana.getByRole("button", { name: "Move the item" }).click();
  await expect(sana).toHaveURL(new RegExp(`/items/${OTHER_KEY}-1$`), SAVED);
  await expect(heading(sana)).toHaveText("Paint the buoys");

  await sana.goto(`/items/${BUOYS}`);
  await expect(sana).toHaveURL(new RegExp(`/items/${OTHER_KEY}-1$`), SAVED);
  await expect(heading(sana)).toHaveText("Paint the buoys");
  // The reader can't browse the other project, so the old key leads nowhere for them, like a missing one.
  const response = await rae.goto(`/items/${BUOYS}`);
  expect(response!.status()).toBe(404);
});

test("10. The audit log shows each permission change", async () => {
  const { orla } = people;
  await orla.goto("/admin/audit");
  await expect(heading(orla)).toHaveText("Audit log", SAVED);
  // Narrowed with the screen's filter: the kind of event and the SBU.
  await orla.getByLabel("Kind of event").selectOption("sbus");
  await orla.getByRole("button", { name: "Show" }).click();
  await expect(orla).toHaveURL(/kind=sbus/, SAVED);
  // The event cell also names the event's SBU.
  const row = (actor: string, event: string) =>
    orla.getByRole("row").filter({ hasText: actor }).filter({ has: orla.getByRole("cell", { name: new RegExp(`^${event}`) }) });
  const show = (kind: string, sbu: string) => orla.goto(`/admin/audit?kind=${kind}&sbu=${sbu}`);

  await show("sbus", ids.north);
  await expect(row("Sana Lindqvist", "Added to a group").first()).toBeVisible(SAVED);
  await expect(row("Sana Lindqvist", "Removed from an SBU").first()).toBeVisible();
  await show("projects", ids.north);
  await expect(row("Sana Lindqvist", "Project access changed").first()).toBeVisible(SAVED);
  await show("projects", ids.south);
  await expect(row("Tom Ashby", "Project access changed").first()).toBeVisible(SAVED);
  await show("items", ids.north);
  const restricted = row("Sana Lindqvist", "Item restricted").first();
  await expect(restricted).toBeVisible(SAVED);
  // The organization admin has no project access, so the restricted item is never named to them.
  await expect(restricted).toContainText("An item you can't open");
  await expect(orla.getByRole("main")).not.toContainText("Leaking hull valve");
});

test("no screen broke the content policy or logged an error (D4)", () => {
  expect(consoleProblems).toEqual([]);
});
