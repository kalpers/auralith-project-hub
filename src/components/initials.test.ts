import { describe, expect, it } from "vitest";

import { initialsOf } from "./initials";

describe("initials", () => {
  it("take the first and last names", () => {
    expect(initialsOf("Ada Admin")).toBe("AA");
    expect(initialsOf("  maria  de la  Cruz ")).toBe("MC");
    expect(initialsOf("Plato")).toBe("P");
  });

  it("read letters from any script, with their marks", () => {
    expect(initialsOf("Ébène Ōta")).toBe("ÉŌ");
    expect(initialsOf("李 小龙")).toBe("李小");
  });

  it("skip punctuation, and fall back to a question mark", () => {
    expect(initialsOf("(Sam) O'Neil")).toBe("SO");
    expect(initialsOf("—")).toBe("?");
  });
});
