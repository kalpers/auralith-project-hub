import { describe, expect, it } from "vitest";

import {
  mayAdjust,
  mayHoldRole,
  normalizeKey,
  PROJECT_PERMISSIONS,
  ROLE_DEFAULTS,
  ROLE_OPTIONS,
  roleGives,
  suggestKey,
} from "./project-permissions";

describe("roles (12.3, Phase 4 D16 to D18)", () => {
  it("has the 13 permissions of 12.2", () => {
    expect(PROJECT_PERMISSIONS).toHaveLength(13);
  });

  it("gives every role browse", () => {
    expect(roleGives("viewer", [])).toEqual(new Set(["project.browse"]));
    expect(roleGives("member", ["items.edit"])).toEqual(
      new Set(["project.browse", "items.edit"]),
    );
  });

  it("gives Administrator everything, whatever is stored", () => {
    expect(roleGives("administrator", [])).toEqual(new Set(PROJECT_PERMISSIONS));
  });

  it("starts Viewer with browse only and Member without delete, sprints, releases or administer", () => {
    expect(ROLE_DEFAULTS.viewer).toEqual([]);
    expect(ROLE_DEFAULTS.member).not.toContain("items.delete");
    expect(ROLE_DEFAULTS.member).not.toContain("sprints.manage");
    expect(ROLE_DEFAULTS.member).not.toContain("releases.manage");
    expect(ROLE_DEFAULTS.member).not.toContain("project.administer");
    expect(ROLE_DEFAULTS.member).toHaveLength(8);
  });

  it("lets Viewer add only comment", () => {
    expect(mayAdjust("viewer", ["items.comment"])).toBe(true);
    expect(mayAdjust("viewer", [])).toBe(true);
    expect(mayAdjust("viewer", ["items.edit"])).toBe(false);
    expect(mayAdjust("viewer", ["project.administer"])).toBe(false);
  });

  it("lets Member hold anything but administer", () => {
    expect(mayAdjust("member", [...ROLE_OPTIONS.member])).toBe(true);
    expect(mayAdjust("member", ["project.administer"])).toBe(false);
    expect(mayAdjust("member", ["project.browse"])).toBe(false);
    expect(mayAdjust("member", ["items.unknown"])).toBe(false);
  });

  it("keeps defaults within what each role may hold", () => {
    expect(mayAdjust("viewer", ROLE_DEFAULTS.viewer)).toBe(true);
    expect(mayAdjust("member", ROLE_DEFAULTS.member)).toBe(true);
  });
});

describe("who may hold a role (1.4, D19)", () => {
  const project = { sbuId: "own" };

  it("gives another SBU Viewer or Member only", () => {
    expect(mayHoldRole(project, { type: "sbu", id: "other" }, "viewer")).toBe(true);
    expect(mayHoldRole(project, { type: "sbu", id: "other" }, "member")).toBe(true);
    expect(mayHoldRole(project, { type: "sbu", id: "other" }, "administrator")).toBe(false);
  });

  it("lets the owning SBU, groups and people hold any role", () => {
    expect(mayHoldRole(project, { type: "sbu", id: "own" }, "administrator")).toBe(true);
    expect(mayHoldRole(project, { type: "group", id: "g" }, "administrator")).toBe(true);
    expect(mayHoldRole(project, { type: "user", id: "u" }, "administrator")).toBe(true);
  });
});

describe("keys (1.2, D10)", () => {
  it.each([
    ["WEB", "WEB"],
    ["web", "WEB"],
    [" Ops ", "OPS"],
    ["AB", "AB"],
    ["ABCDEFGHIJ", "ABCDEFGHIJ"],
  ])("accepts %j as %s", (input, key) => {
    expect(normalizeKey(input)).toBe(key);
  });

  it.each(["A", "ABCDEFGHIJK", "WEB1", "WE-B", "", "ÄBC", "W B"])("refuses %j", (input) => {
    expect(normalizeKey(input)).toBeNull();
  });

  it.each([
    ["Website redesign", "WR"],
    ["Platform", "PLATFORM"],
    ["Customer support portal", "CSP"],
    ["Café menu", "CM"],
    ["", ""],
    ["Extraordinarily", "EXTRAORDIN"],
  ])("suggests a key for %j", (name, key) => {
    expect(suggestKey(name)).toBe(key);
  });
});
