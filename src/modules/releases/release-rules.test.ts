import { describe, expect, it } from "vitest";

import {
  changedIds,
  compareNames,
  compareVersions,
  defaultAssignee,
  groupReleaseNotes,
  isOverdue,
  MAX_RELEASE_DESCRIPTION,
  MAX_RELEASE_NAME,
  mayChooseVersion,
  normalizeIdList,
  normalizeReleaseDescription,
  normalizeReleaseName,
  releaseNotesText,
  releaseSearchText,
  stepTarget,
  validVersionDates,
  versionProgress,
} from "./release-rules";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

describe("names, descriptions and dates (Phase 15 D1, D6)", () => {
  it("trims names and refuses empty, long and multi-line ones", () => {
    expect(normalizeReleaseName("  1.0  ")).toBe("1.0");
    expect(normalizeReleaseName("   ")).toBeNull();
    expect(normalizeReleaseName("a".repeat(MAX_RELEASE_NAME))).toHaveLength(MAX_RELEASE_NAME);
    expect(normalizeReleaseName("a".repeat(MAX_RELEASE_NAME + 1))).toBeNull();
    expect(normalizeReleaseName("one\ntwo")).toBeNull();
  });

  it("allows empty and multi-line descriptions up to the limit, without control characters", () => {
    expect(normalizeReleaseDescription("")).toBe("");
    expect(normalizeReleaseDescription("first\nsecond")).toBe("first\nsecond");
    expect(normalizeReleaseDescription("a".repeat(MAX_RELEASE_DESCRIPTION + 1))).toBeNull();
    expect(normalizeReleaseDescription("bell\u0007")).toBeNull();
  });

  it("needs real days, the start no later than the release", () => {
    expect(validVersionDates(null, null)).toBe(true);
    expect(validVersionDates("2026-12-01", "2026-12-01")).toBe(true);
    expect(validVersionDates("2026-12-02", "2026-12-01")).toBe(false);
    expect(validVersionDates("2026-02-30", null)).toBe(false);
    expect(validVersionDates(null, "soon")).toBe(false);
  });
});

describe("a version's life (13.3, 13.5, D9)", () => {
  it("releases, unreleases, archives only released ones, and unarchives", () => {
    expect(stepTarget("unreleased", "release")).toBe("released");
    expect(stepTarget("released", "unrelease")).toBe("unreleased");
    expect(stepTarget("released", "archive")).toBe("archived");
    expect(stepTarget("archived", "unarchive")).toBe("released");
    expect(stepTarget("unreleased", "archive")).toBeNull();
    expect(stepTarget("released", "release")).toBeNull();
    expect(stepTarget("archived", "unrelease")).toBeNull();
  });

  it("offers unreleased and released versions to choose, never archived ones (D11)", () => {
    expect(mayChooseVersion("unreleased")).toBe(true);
    expect(mayChooseVersion("released")).toBe(true);
    expect(mayChooseVersion("archived")).toBe(false);
  });

  it("is overdue only while unreleased after its release date (D7)", () => {
    expect(isOverdue("unreleased", "2026-12-04", "2026-12-05")).toBe(true);
    expect(isOverdue("unreleased", "2026-12-05", "2026-12-05")).toBe(false);
    expect(isOverdue("released", "2026-12-01", "2026-12-05")).toBe(false);
    expect(isOverdue("unreleased", null, "2026-12-05")).toBe(false);
  });
});

describe("ordering (D7)", () => {
  it("orders by release date with undated last, then start date, then name", () => {
    const versions = [
      { name: "b", startDate: null, releaseDate: null },
      { name: "a", startDate: null, releaseDate: null },
      { name: "late", startDate: null, releaseDate: "2027-02-01" },
      { name: "early-start", startDate: "2026-11-01", releaseDate: "2027-01-01" },
      { name: "later-start", startDate: "2026-12-01", releaseDate: "2027-01-01" },
    ];
    expect([...versions].sort(compareVersions).map((v) => v.name)).toEqual([
      "early-start",
      "later-start",
      "late",
      "a",
      "b",
    ]);
  });

  it("orders names without regard to case", () => {
    expect(["beta", "Alpha", "alpha"].map((name) => ({ name })).sort(compareNames).map((c) => c.name)).toEqual([
      "Alpha",
      "alpha",
      "beta",
    ]);
  });
});

describe("components on new items (D2, D3)", () => {
  it("takes the first component by name whose assignee can still be assigned", () => {
    const components = [
      { name: "Web", defaultAssigneeUserId: id(2) },
      { name: "API", defaultAssigneeUserId: id(1) },
      { name: "Docs", defaultAssigneeUserId: null },
    ];
    expect(defaultAssignee(components, new Set([id(1), id(2)]))).toBe(id(1));
    expect(defaultAssignee(components, new Set([id(2)]))).toBe(id(2));
    expect(defaultAssignee(components, new Set())).toBeNull();
    expect(defaultAssignee([], new Set([id(1)]))).toBeNull();
  });
});

describe("lists of IDs (D4, D10, D26)", () => {
  it("sorts, lowercases and removes repeats, within the limit", () => {
    expect(normalizeIdList([id(2), id(1).toUpperCase(), id(2)], 20)).toEqual([id(1), id(2)]);
    expect(normalizeIdList([], 20)).toEqual([]);
    expect(normalizeIdList([id(1), id(2), id(3)], 2)).toBeNull();
    expect(normalizeIdList(["nope"], 20)).toBeNull();
    expect(normalizeIdList("nope", 20)).toBeNull();
  });

  it("adds and removes for bulk edit", () => {
    expect(changedIds([id(1), id(2)], [id(3)], [id(1)])).toEqual([id(2), id(3)]);
    expect(changedIds([id(1)], [id(1)], [])).toEqual([id(1)]);
  });
});

describe("progress and release notes (13.4, D16, D17)", () => {
  it("counts by status category and rounds percent done down", () => {
    expect(
      versionProgress([
        { category: "todo", count: 1 },
        { category: "in_progress", count: 1 },
        { category: "done", count: 1 },
      ]),
    ).toEqual({ todo: 1, inProgress: 1, done: 1, total: 3, percentDone: 33 });
    expect(versionProgress([])).toEqual({ todo: 0, inProgress: 0, done: 0, total: 0, percentDone: 0 });
    expect(versionProgress([{ category: "done", count: 4 }]).percentDone).toBe(100);
  });

  it("groups finished items by type in the given order, keys in number order", () => {
    const groups = groupReleaseNotes(
      [
        { key: "WEB-10", summary: "Ten", typeId: "bug", typeName: "Bug" },
        { key: "WEB-9", summary: "Nine", typeId: "bug", typeName: "Bug" },
        { key: "WEB-2", summary: "Two", typeId: "story", typeName: "Story" },
      ],
      ["story", "bug"],
    );
    expect(groups).toEqual([
      { typeName: "Story", items: [{ key: "WEB-2", summary: "Two" }] },
      {
        typeName: "Bug",
        items: [
          { key: "WEB-9", summary: "Nine" },
          { key: "WEB-10", summary: "Ten" },
        ],
      },
    ]);
    expect(releaseNotesText("Web", "1.0", groups)).toBe(
      "Release notes: Web 1.0\n\nStory\n- WEB-2 Two\n\nBug\n- WEB-9 Nine\n- WEB-10 Ten\n",
    );
    expect(releaseNotesText("Web", "1.0", [])).toBe("Release notes: Web 1.0\n\nNo finished items.\n");
  });

  it("writes a search for a version's or component's items, the name quoted", () => {
    expect(releaseSearchText("WEB", "fix version", "1.0")).toBe('project = WEB and fix version = "1.0"');
    expect(releaseSearchText("WEB", "component", 'Say "hi"')).toBe('project = WEB and component = "Say \\"hi\\""');
  });
});
