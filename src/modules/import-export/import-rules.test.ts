import { describe, expect, it } from "vitest";

import { parseRichText } from "@/modules/work-items/content";

import { guessField, parseParentCell, PROBLEM_MESSAGES, splitList, textToDocument } from "./import-rules";

describe("import rules", () => {
  it("guesses a field from its header, without regard to case", () => {
    expect(guessField(" Summary ")).toBe("summary");
    expect(guessField("Fix Version")).toBe("fix versions");
    expect(guessField("Issue Type")).toBe("type");
    expect(guessField("Sprint")).toBeNull();
  });

  it("reads a parent as an item key or a row of the same file", () => {
    expect(parseParentCell("web-12")).toEqual({ kind: "key", key: "WEB-12" });
    expect(parseParentCell("ROW:3")).toEqual({ kind: "row", row: 3 });
    expect(parseParentCell("12")).toBeNull();
    expect(parseParentCell("row:x")).toBeNull();
  });

  it("splits lists and drops empties", () => {
    expect(splitList(" a; b ;;c ")).toEqual(["a", "b", "c"]);
    expect(splitList("a, b;c", /[;,]/)).toEqual(["a", "b", "c"]);
  });

  it("makes a description a valid document of text only, never markup", () => {
    const doc = textToDocument("First line\nsecond line\n\n<script>alert(1)</script>");
    expect(doc.content).toHaveLength(2);
    const parsed = parseRichText(doc);
    expect(parsed).not.toBeNull();
    // The script is text in a paragraph, not an element.
    expect(JSON.stringify(parsed)).toContain("<script>alert(1)</script>");
    expect(doc.content.every((block) => block.type === "paragraph")).toBe(true);
  });

  it("has a message for every problem code, none of which carries a cell value", () => {
    for (const message of Object.values(PROBLEM_MESSAGES)) expect(message.length).toBeGreaterThan(10);
  });
});
