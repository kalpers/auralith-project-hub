import { sql } from "drizzle-orm";
import { expect, it } from "vitest";

import { getDatabase } from "@/db";
import { isDatabaseHealthy } from "@/infrastructure/health/check-health";

it("queries the test database through the database layer", async () => {
  const rows = await getDatabase().execute(sql`select 1 as one, current_database() as name`);
  expect(rows[0]).toMatchObject({ one: 1, name: expect.stringMatching(/_test$/) });
});

it("reports database health", async () => {
  expect(await isDatabaseHealthy(getDatabase)).toBe(true);
  expect(
    await isDatabaseHealthy(() => {
      throw new Error("unreachable");
    }),
  ).toBe(false);
});

it("runs with JIT compilation off, which the permission queries would otherwise trigger on every call", async () => {
  const rows = await getDatabase().execute(sql`select current_setting('jit') as jit`);
  expect(rows[0]).toMatchObject({ jit: "off" });
});
