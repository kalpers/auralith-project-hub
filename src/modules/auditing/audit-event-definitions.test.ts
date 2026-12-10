import { expect, it } from "vitest";

import { auditEventDefinitions, parseAuditDetails } from "./audit-event-definitions";
import { AUDIT_EVENT_LABELS, AUDIT_KINDS } from "./audit-labels";

it("accepts a known event with its allowed details", () => {
  expect(parseAuditDetails("organization.created", {})).toEqual({});
});

it("refuses unknown events and fields", () => {
  expect(() => parseAuditDetails("organization.unknown", {})).toThrow("Unknown");
  expect(() => parseAuditDetails("toString", {})).toThrow("Unknown");
  expect(() => parseAuditDetails("organization.created", { name: "x" })).toThrow();
});

it("has a plain-words label for every event and none for an event that doesn't exist", () => {
  const events = Object.keys(auditEventDefinitions).sort();
  expect(Object.keys(AUDIT_EVENT_LABELS).sort()).toEqual(events);
  for (const label of Object.values(AUDIT_EVENT_LABELS)) expect(label.trim().length).toBeGreaterThan(0);
});

it("puts every event in a kind the viewer can filter by", () => {
  for (const event of Object.keys(auditEventDefinitions)) {
    const covered = Object.values(AUDIT_KINDS).some((kind) =>
      (kind.matches as readonly string[]).some((match) => (match.endsWith(".") ? event.startsWith(match) : event === match)),
    );
    expect(covered, event).toBe(true);
  }
});
