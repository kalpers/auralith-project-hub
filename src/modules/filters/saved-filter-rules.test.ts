import { describe, expect, it } from "vitest";

import {
  bulkFieldNames,
  changedLabels,
  MAX_BULK_CHANGES,
  normalizeFilterName,
  orderBulkChanges,
} from "./saved-filter-rules";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

describe("saved filter names (Phase 14 D20)", () => {
  it("trims, and refuses empty, long or multi-line names", () => {
    expect(normalizeFilterName("  My bugs ")).toBe("My bugs");
    expect(normalizeFilterName("   ")).toBeNull();
    expect(normalizeFilterName("x".repeat(101))).toBeNull();
    expect(normalizeFilterName("x".repeat(100))).toHaveLength(100);
    expect(normalizeFilterName("two\nlines")).toBeNull();
  });
});

describe("bulk edit changes (D26)", () => {
  it("puts field changes first and the transition last", () => {
    const ordered = orderBulkChanges([
      { field: "transition", toStatusId: id(1), resolutionId: null },
      { field: "priority", value: id(2) },
      { field: "labels-add", value: ["ui"] },
    ]);
    expect(ordered?.map((change) => change.field)).toEqual(["priority", "labels-add", "transition"]);
  });

  it("refuses none, too many, a field twice, a label both added and removed, and bad values", () => {
    expect(orderBulkChanges([])).toBeNull();
    expect(orderBulkChanges(Array.from({ length: MAX_BULK_CHANGES + 1 }, (_, i) => ({ field: "custom", fieldId: id(i), value: null })))).toBeNull();
    expect(orderBulkChanges([{ field: "priority", value: id(1) }, { field: "priority", value: id(2) }])).toBeNull();
    expect(
      orderBulkChanges([
        { field: "labels-add", value: ["UI"] },
        { field: "labels-remove", value: ["ui"] },
      ]),
    ).toBeNull();
    expect(orderBulkChanges([{ field: "dueDate", value: "soon" }])).toBeNull();
    expect(orderBulkChanges([{ field: "description", value: "x" }])).toBeNull();
    expect(orderBulkChanges("nonsense")).toBeNull();
  });

  it("allows two custom fields, which are different changes", () => {
    expect(orderBulkChanges([{ field: "custom", fieldId: id(1), value: "a" }, { field: "custom", fieldId: id(2), value: true }])).toHaveLength(2);
  });

  it("adds and removes labels case-insensitively, keeping the item's spelling and order", () => {
    expect(changedLabels(["UI", "backend", "Docs"], ["ui", "release"], ["DOCS"])).toEqual(["UI", "backend", "release"]);
    expect(changedLabels([], ["a", "A"], [])).toEqual(["a"]);
  });

  it("names the fields changed, with both label changes as labels", () => {
    expect(
      bulkFieldNames([
        { field: "labels-add", value: ["a"] },
        { field: "labels-remove", value: ["b"] },
        { field: "custom", fieldId: id(1), value: null },
        { field: "custom", fieldId: id(2), value: null },
      ]),
    ).toEqual(["labels", "custom"]);
  });
});

describe("bulk changes to components and versions (Phase 15 D26)", () => {
  it("accepts adding and removing each, and names them by field", () => {
    const changes = orderBulkChanges([
      { field: "components-add", value: [id(1)] },
      { field: "fixVersions-remove", value: [id(2)] },
      { field: "affectsVersions-add", value: [id(3)] },
    ]);
    expect(changes).toHaveLength(3);
    expect(bulkFieldNames(changes!)).toEqual(["components", "fixVersions", "affectsVersions"]);
  });

  it("refuses the same ID both added and removed, an empty list and bad IDs", () => {
    expect(
      orderBulkChanges([
        { field: "fixVersions-add", value: [id(1)] },
        { field: "fixVersions-remove", value: [id(1)] },
      ]),
    ).toBeNull();
    expect(orderBulkChanges([{ field: "components-add", value: [] }])).toBeNull();
    expect(orderBulkChanges([{ field: "components-add", value: ["nope"] }])).toBeNull();
    expect(
      orderBulkChanges([
        { field: "fixVersions-add", value: [id(1)] },
        { field: "affectsVersions-remove", value: [id(1)] },
      ]),
    ).toHaveLength(2);
  });
});
