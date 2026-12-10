import { describe, expect, it } from "vitest";

import { AUDIT_KIND_NAMES } from "./audit-labels";
import {
  AUDIT_EXPORT_LIMIT,
  decodeCursor,
  encodeCursor,
  filterParams,
  filtersUsed,
  kindOfEvent,
  kindPatterns,
  parseAuditFilter,
} from "./audit-rules";

const id = "7c1e2f0e-3b1d-4c55-9a53-0f3d6f2a9b11";
const at = "2026-12-09T10:00:00.123456Z";

describe("audit paging", () => {
  it("round trips a cursor and ignores anything malformed", () => {
    expect(decodeCursor(encodeCursor(at, id), "older")).toEqual({ at, id, direction: "older" });
    expect(decodeCursor("nonsense", "older")).toBeUndefined();
    expect(decodeCursor(`${at}_not-an-id`, "newer")).toBeUndefined();
    expect(decodeCursor(`2026-12-09T10:00:00Z_${id}`, "newer")).toBeUndefined();
    expect(decodeCursor(`${at}_${id}_extra`, "older")).toBeUndefined();
    expect(decodeCursor(undefined, "older")).toBeUndefined();
  });
});

describe("audit filters", () => {
  it("reads valid values and leaves out the rest", () => {
    const values: Record<string, string> = { from: "2026-12-01", to: "not a date", kind: "items", actor: id, target: "x", sbu: "" };
    const filter = parseAuditFilter((name) => values[name]);
    expect(filter).toEqual({ from: "2026-12-01", kind: "items", actorUserId: id });
    expect(filtersUsed(filter)).toEqual(["from", "kind", "actor"]);
    expect(filterParams(filter).to).toBe("");
  });

  it("refuses a kind that isn't one", () => {
    expect(parseAuditFilter((name) => (name === "kind" ? "everything" : undefined))).toEqual({});
  });

  it("maps kinds to event patterns, and events to kinds", () => {
    expect(kindPatterns("sign-in")).toEqual(["auth.%"]);
    expect(kindPatterns("import-export")).toContain("items.exported");
    expect(kindOfEvent("auth.signed-in")).toBe("sign-in");
    expect(kindOfEvent("imports.started")).toBe("import-export");
    expect(kindOfEvent("nothing.here")).toBeUndefined();
    expect(AUDIT_KIND_NAMES).toContain("system");
  });

  it("caps an export at the size of an item export", () => {
    expect(AUDIT_EXPORT_LIMIT).toBe(5_000);
  });
});
