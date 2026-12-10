import { writeFileSync } from "node:fs";

import { chromium, type Browser, type BrowserContext, type Page } from "@playwright/test";

import { StepError } from "./stats";

/**
 * A person using the screens in headless Chromium (Phase 21 D7): boards with their live stream
 * open, comments, search, notifications, and the background jobs (bulk edit, CSV import). Each has
 * their own context, cookies and network address. Ported from the Knowledge Hub's load test.
 */
export class BrowserPerson {
  private constructor(
    readonly context: BrowserContext,
    readonly page: Page,
    private readonly leaked: (text: string) => boolean,
  ) {}

  static launch(): Promise<Browser> {
    return chromium.launch({ headless: true });
  }

  /** `leaked` says whether a screen's text holds anything this person may not view (D9). */
  static async open(browser: Browser, baseUrl: string, address: string, email: string, password: string, leaked: (text: string) => boolean) {
    const context = await browser.newContext({
      baseURL: baseUrl,
      extraHTTPHeaders: { "X-Forwarded-For": address },
      viewport: { width: 1600, height: 900 },
    });
    context.setDefaultTimeout(30_000);
    const page = await context.newPage();
    await page.goto("/sign-in");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.getByRole("heading", { level: 1, name: /^Welcome, / }).waitFor();
    return new BrowserPerson(context, page, leaked);
  }

  /** Checks the screen holds nothing this person may not view. */
  private async check(): Promise<void> {
    if (this.leaked(await this.page.locator("body").innerText())) throw new StepError("leak");
  }

  /** Opens a board and waits for its live stream, which then stays open until the next step. */
  async board(projectKey: string): Promise<void> {
    await this.page.goto(`/projects/${projectKey}/board`);
    // A hidden marker: attached, never visible.
    await this.page.locator('[data-testid="live"][data-state="open"]').waitFor({ state: "attached" });
    await this.check();
  }

  async comment(itemKey: string, words: string): Promise<void> {
    await this.page.goto(`/items/${itemKey}`);
    await this.page.getByRole("textbox", { name: "New comment" }).click();
    await this.page.keyboard.type(words);
    await this.page.getByRole("button", { name: "Comment", exact: true }).click();
    await this.page.getByText(words).first().waitFor();
    await this.check();
  }

  async search(query: string): Promise<void> {
    await this.page.goto(`/search?q=${encodeURIComponent(query)}`);
    await this.page.getByRole("heading", { level: 1 }).first().waitFor();
    await this.check();
  }

  async notifications(): Promise<void> {
    await this.page.goto("/notifications");
    await this.page.getByRole("heading", { name: "Notifications", level: 1 }).waitFor();
    await this.check();
  }

  /** A bulk edit of a few items' priority, waited for until the job has finished (8.6). */
  async bulkEdit(itemIds: readonly string[], priority: string): Promise<void> {
    await this.page.goto(`/bulk/new?ids=${itemIds.join(",")}`);
    await this.page.getByRole("heading", { level: 1, name: "Bulk edit" }).waitFor();
    await this.page.getByRole("checkbox", { name: "Change priority" }).check();
    await this.page.getByRole("combobox", { name: "Priority" }).selectOption({ label: priority });
    await this.page.getByRole("button", { name: "Start bulk edit" }).click();
    await this.page.waitForURL(/\/bulk\/[0-9a-f-]{36}$/);
    await this.waitForText("Finished", 300_000);
  }

  /** A small CSV import: upload, check, start, and wait until it has created the items (17.2). */
  async importCsv(projectKey: string, file: string, rows: string[]): Promise<void> {
    writeFileSync(file, ["Summary,Type", ...rows.map((row) => `${row},Task`)].join("\r\n"));
    await this.page.goto(`/projects/${projectKey}/import`);
    await this.page.getByLabel("CSV file").setInputFiles(file);
    await this.page.getByRole("button", { name: "Upload and continue" }).click();
    await this.page.waitForURL(/\/import\/[0-9a-f-]{36}$/);
    await this.page.getByRole("button", { name: "Check the file" }).click();
    await this.waitForText(`Checked: ${rows.length} rows would be created`, 300_000);
    await this.page.getByRole("button", { name: "Start the import" }).click();
    await this.waitForText(`${rows.length} items created`, 300_000);
  }

  /** Reloads until the text shows, as the job screens refresh by themselves only now and then. */
  private async waitForText(text: string, timeoutMs: number): Promise<void> {
    const deadline = performance.now() + timeoutMs;
    for (;;) {
      if (await this.page.getByText(text).first().isVisible()) return;
      if (performance.now() > deadline) throw new StepError("timeout");
      await this.page.waitForTimeout(2_000);
      await this.page.reload();
    }
  }

  async close(): Promise<void> {
    await this.context.close();
  }
}
