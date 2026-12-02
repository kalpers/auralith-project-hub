import { expect, it } from "vitest";

import { parseAuditDetails } from "./audit-event-definitions";

it("accepts a known event with its allowed details", () => {
  expect(parseAuditDetails("organization.created", {})).toEqual({});
});

it("refuses unknown events and fields", () => {
  expect(() => parseAuditDetails("organization.unknown", {})).toThrow("Unknown");
  expect(() => parseAuditDetails("toString", {})).toThrow("Unknown");
  expect(() => parseAuditDetails("organization.created", { name: "x" })).toThrow();
});
