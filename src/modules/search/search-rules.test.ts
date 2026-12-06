import { describe, expect, it } from "vitest";

import { documentText, indexedText, isSearchLanguage, MAX_INDEXED, prefixQuery } from "./search-rules";

describe("search rules (Phase 14 D9 to D12, D24)", () => {
  it("knows its two languages", () => {
    expect(isSearchLanguage("english")).toBe(true);
    expect(isSearchLanguage("simple")).toBe(true);
    expect(isSearchLanguage("german")).toBe(false);
    expect(isSearchLanguage(null)).toBe(false);
  });

  it("indexes text on one line, without control characters, cut to the limit", () => {
    expect(indexedText("  Login\n\tfails\u0000 twice ")).toBe("Login fails twice");
    expect([...indexedText("é".repeat(MAX_INDEXED + 5))]).toHaveLength(MAX_INDEXED);
  });

  it("indexes the words of rich text", () => {
    const doc = {
      type: "doc" as const,
      content: [
        { type: "paragraph" as const, content: [{ type: "text" as const, text: "Steps to" }] },
        { type: "paragraph" as const, content: [{ type: "text" as const, text: "reproduce" }] },
      ],
    };
    expect(documentText(doc)).toContain("reproduce");
    expect(documentText(null)).toBe("");
  });

  it("turns typed text into word prefixes, letting nothing else through", () => {
    expect(prefixQuery("Log fail")).toBe("'log':* & 'fail':*");
    expect(prefixQuery("it's (a) & | ! test")).toBe("'it':* & 's':* & 'a':* & 'test':*");
    expect(prefixQuery("   ")).toBeUndefined();
    expect(prefixQuery("& | !")).toBeUndefined();
    expect(prefixQuery(Array.from({ length: 20 }, (_, i) => `w${i}`).join(" "))?.split(" & ")).toHaveLength(10);
  });
});
