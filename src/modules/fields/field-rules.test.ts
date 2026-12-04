import { describe, expect, it } from "vitest";

import {
  cardText,
  checkTypeSetup,
  FIELD_TYPES,
  MAX_FIELDS_PER_TYPE,
  mayBeRequired,
  missingRequired,
  normalizeFieldHelp,
  normalizeFieldName,
  normalizeInstant,
  normalizeNumber,
  normalizeOptionName,
  normalizeUrl,
  parseFieldValue,
  plainText,
  sameValue,
  VALUE_COLUMN,
  type FieldType,
} from "./field-rules";

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const doc = (text: string) => ({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });

describe("names and help text (D2, D3)", () => {
  it("keeps one line, trimmed, within the limits", () => {
    expect(normalizeFieldName("  Customer  ")).toBe("Customer");
    expect(normalizeFieldName("")).toBeNull();
    expect(normalizeFieldName("x".repeat(41))).toBeNull();
    expect(normalizeFieldName("Two\nlines")).toBeNull();
    expect(normalizeOptionName("x".repeat(60))).toBe("x".repeat(60));
    expect(normalizeOptionName("x".repeat(61))).toBeNull();
    expect(normalizeFieldHelp("  ")).toBe("");
    expect(normalizeFieldHelp("x".repeat(201))).toBeNull();
    expect(normalizeFieldHelp("Who asked\u0007")).toBeNull();
  });
});

describe("values by type (D7)", () => {
  it("short text: one line, up to 255, empty is none", () => {
    expect(parseFieldValue("short-text", " Acme ")).toBe("Acme");
    expect(parseFieldValue("short-text", "  ")).toBeNull();
    expect(parseFieldValue("short-text", "x".repeat(256))).toBeUndefined();
    expect(parseFieldValue("short-text", "a\nb")).toBeUndefined();
    expect(parseFieldValue("short-text", 5)).toBeUndefined();
  });

  it("long text: the rich text schema, no raw HTML", () => {
    expect(parseFieldValue("long-text", doc("Hello"))).toEqual(doc("Hello"));
    expect(parseFieldValue("long-text", { type: "doc", content: [] })).toBeNull();
    expect(parseFieldValue("long-text", "<b>hi</b>")).toBeUndefined();
    expect(parseFieldValue("long-text", { type: "doc", content: [{ type: "html", content: "x" }] })).toBeUndefined();
  });

  it("numbers: 12 digits before the point and 4 after, canonical", () => {
    expect(normalizeNumber("007.50")).toBe("7.5");
    expect(normalizeNumber("-0.000")).toBe("0");
    expect(normalizeNumber("-12")).toBe("-12");
    expect(normalizeNumber("999999999999.9999")).toBe("999999999999.9999");
    expect(normalizeNumber("1000000000000")).toBeUndefined();
    expect(normalizeNumber("1.23456")).toBeUndefined();
    expect(normalizeNumber("1e5")).toBeUndefined();
    expect(parseFieldValue("number", 2.5)).toBe("2.5");
    expect(parseFieldValue("number", Number.NaN)).toBeUndefined();
    expect(parseFieldValue("number", "")).toBeNull();
  });

  it("dates are real days; instants need a zone and come back in UTC", () => {
    expect(parseFieldValue("date", "2026-02-28")).toBe("2026-02-28");
    expect(parseFieldValue("date", "2026-02-30")).toBeUndefined();
    expect(normalizeInstant("2026-12-03T10:00+02:00")).toBe("2026-12-03T08:00:00.000Z");
    expect(normalizeInstant("2026-12-03T10:00:00Z")).toBe("2026-12-03T10:00:00.000Z");
    expect(normalizeInstant("2026-12-03T10:00")).toBeUndefined();
    expect(normalizeInstant("2026-02-30T10:00Z")).toBeUndefined();
    expect(parseFieldValue("date-time", "")).toBeNull();
  });

  it("choices and people: IDs, deduplicated and sorted, within the limits", () => {
    expect(parseFieldValue("single-choice", A.toUpperCase())).toBe(A);
    expect(parseFieldValue("single-choice", "not an id")).toBeUndefined();
    expect(parseFieldValue("multiple-choice", [B, A, B])).toEqual([A, B]);
    expect(parseFieldValue("multiple-choice", [])).toBeNull();
    expect(parseFieldValue("multiple-choice", ["x"])).toBeUndefined();
    const many = (n: number) =>
      Array.from({ length: n }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`);
    expect(parseFieldValue("people", many(20))).toHaveLength(20);
    expect(parseFieldValue("people", many(21))).toBeUndefined();
    expect(parseFieldValue("multiple-choice", many(50))).toHaveLength(50);
    expect(parseFieldValue("multiple-choice", many(51))).toBeUndefined();
    expect(parseFieldValue("person", A)).toBe(A);
  });

  it("checkbox: on is true, off is none", () => {
    expect(parseFieldValue("checkbox", true)).toBe(true);
    expect(parseFieldValue("checkbox", false)).toBeNull();
    expect(parseFieldValue("checkbox", "on")).toBeUndefined();
  });

  it("addresses: http and https only", () => {
    expect(normalizeUrl("https://example.com/a?b=1")).toBe("https://example.com/a?b=1");
    expect(normalizeUrl("http://example.com")).toBe("http://example.com");
    expect(normalizeUrl("javascript:alert(1)")).toBeUndefined();
    expect(normalizeUrl("mailto:a@example.com")).toBeUndefined();
    expect(normalizeUrl("https://example.com/a b")).toBeUndefined();
    expect(normalizeUrl(`https://example.com/${"a".repeat(2000)}`)).toBeUndefined();
  });

  it("every type has a column", () => {
    for (const type of FIELD_TYPES) expect(VALUE_COLUMN[type]).toMatch(/_value$|_id$/);
  });
});

describe("comparing shown and current values (2.9, D9)", () => {
  it("lists compare as sets, a checkbox's false is none, instants as moments, numbers by value", () => {
    expect(sameValue("multiple-choice", [B, A], [A, B])).toBe(true);
    expect(sameValue("people", [], null)).toBe(true);
    expect(sameValue("checkbox", false, null)).toBe(true);
    expect(sameValue("checkbox", true, null)).toBe(false);
    expect(sameValue("date-time", "2026-12-03T10:00:00+02:00", "2026-12-03T08:00:00.000Z")).toBe(true);
    expect(sameValue("number", "7.50", "7.5")).toBe(true);
    expect(sameValue("short-text", "a", "b")).toBe(false);
    expect(sameValue("long-text", doc("x"), doc("x") as never)).toBe(true);
  });
});

describe("required fields (7.3, D14)", () => {
  const field = (id: string, type: FieldType, required: boolean) => ({ id, type, required });
  it("lists empty required fields; a checkbox is never required", () => {
    expect(
      missingRequired([field("a", "short-text", true), field("b", "checkbox", true), field("c", "date", false)], {}),
    ).toEqual(["a"]);
    expect(missingRequired([field("a", "short-text", true)], { a: "x" })).toEqual([]);
    expect(mayBeRequired("checkbox")).toBe(false);
    expect(mayBeRequired("people")).toBe(true);
  });

  it("checks a type's setup", () => {
    const known = new Map<string, { type: FieldType; retired: boolean }>([
      [A, { type: "short-text", retired: false }],
      [B, { type: "checkbox", retired: false }],
    ]);
    expect(checkTypeSetup([{ fieldId: A, required: true }], known)).toBeNull();
    expect(checkTypeSetup([{ fieldId: A, required: false }, { fieldId: A, required: false }], known)).toBe("duplicate");
    expect(checkTypeSetup([{ fieldId: B, required: true }], known)).toBe("checkbox-required");
    expect(checkTypeSetup([{ fieldId: "other", required: false }], known)).toBe("unknown");
    expect(checkTypeSetup([{ fieldId: A, required: false }], new Map([[A, { type: "date", retired: true }]]))).toBe(
      "unknown",
    );
    const many = Array.from({ length: MAX_FIELDS_PER_TYPE + 1 }, (_, i) => ({ fieldId: String(i), required: false }));
    expect(checkTypeSetup(many, known)).toBe("too-many");
  });
});

describe("card text (D16)", () => {
  const names = { options: { [A]: "High", [B]: "Low" }, people: { [A]: "Ada Lovelace" } };
  it("one short line per type, nothing for empty", () => {
    expect(cardText("checkbox", true, names)).toBe("Yes");
    expect(cardText("checkbox", null, names)).toBeNull();
    expect(cardText("multiple-choice", [A, B], names)).toBe("High, Low");
    expect(cardText("single-choice", A, names)).toBe("High");
    expect(cardText("person", A, names)).toBe("Ada Lovelace");
    expect(cardText("long-text", doc("Some words") as never, names)).toBe("Some words");
    expect(cardText("number", "12.5", names)).toBe("12.5");
    expect(plainText({ type: "doc", content: [] })).toBe("");
  });
});
