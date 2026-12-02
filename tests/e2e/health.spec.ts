import { expect, test } from "@playwright/test";

test("the health endpoint answers without sign-in and exposes only status", async ({ request }) => {
  const response = await request.get("/api/health");
  expect(response.status()).toBe(200);
  expect(await response.json()).toEqual({ status: "ok", database: "connected" });
});
