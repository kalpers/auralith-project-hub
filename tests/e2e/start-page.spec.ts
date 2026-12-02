import { expect, test } from "@playwright/test";

import { PRODUCT_NAME } from "../../src/config/product";

test("the start page shows the product name and a healthy database", async ({ page }) => {
  await page.goto("/");

  await expect(page).toHaveTitle(PRODUCT_NAME);
  await expect(page.getByRole("heading", { name: PRODUCT_NAME })).toBeVisible();
  await expect(page.getByText("Web and database: healthy")).toBeVisible();
});

test("the health endpoint exposes only status", async ({ request }) => {
  const response = await request.get("/api/health");
  expect(response.status()).toBe(200);
  expect(await response.json()).toEqual({ status: "ok", database: "connected" });
});
