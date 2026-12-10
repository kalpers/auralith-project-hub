import { expect, it } from "vitest";

import { retentionRows } from "./retention";

it("lists audit as kept always and every period from the constants the clean-ups use", () => {
  const rows = Object.fromEntries(retentionRows().map((row) => [row.what, row.kept]));
  expect(rows["Audit log, item history and work logs"]).toMatch(/^Always/);
  expect(rows["Items in the trash"]).toContain("30 days");
  expect(rows["Notifications"]).toBe("90 days");
  expect(rows["Delivered email and notices waiting to send"]).toBe("30 days");
  expect(rows["Retry keys that make a repeated request safe"]).toBe("24 hours");
  expect(rows["CSV files being imported"]).toContain("7 days");
  expect(retentionRows().every((row) => row.what && row.kept)).toBe(true);
});
