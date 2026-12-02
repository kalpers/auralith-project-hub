import { describe, expect, it } from "vitest";

import { compareCells } from "./compare-cells";

describe("table sorting", () => {
  it("sorts numbers by value and text by language rules, with empty cells last", () => {
    expect(["10", "9", "", "2"].sort(compareCells)).toEqual(["2", "9", "10", ""]);
    expect(["bea", "Ada", "Émile", "carl"].sort(compareCells)).toEqual(["Ada", "bea", "carl", "Émile"]);
    expect(["item 10", "item 2"].sort(compareCells)).toEqual(["item 2", "item 10"]);
  });
});
