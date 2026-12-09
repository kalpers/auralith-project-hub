import { describe, expect, it } from "vitest";

import { csvCell, csvLine, CsvError, guardFormula, parseCsv } from "./csv";

const limits = { maxRows: 100, maxColumns: 10, maxCellLength: 50 };

describe("parseCsv", () => {
  it("reads plain rows with CRLF, LF and no final line break", () => {
    expect(parseCsv("a,b\r\nc,d\ne,f", limits)).toEqual([["a", "b"], ["c", "d"], ["e", "f"]]);
  });

  it("drops a byte order mark and blank lines", () => {
    expect(parseCsv("﻿a,b\n\n\nc,d\n", limits)).toEqual([["a", "b"], ["c", "d"]]);
  });

  it("reads quotes, doubled quotes, commas and line breaks inside quotes", () => {
    expect(parseCsv('"a,1","say ""hi""","x\r\ny"\n', limits)).toEqual([["a,1", 'say "hi"', "x\r\ny"]]);
  });

  it("keeps empty cells and ragged rows", () => {
    expect(parseCsv("a,,c\nd\n,\n", limits)).toEqual([["a", "", "c"], ["d"], ["", ""]]);
  });

  it("keeps a quoted empty cell as a row", () => {
    expect(parseCsv('""\n', limits)).toEqual([[""]]);
  });

  it("refuses an unclosed quote, a stray quote and what goes over a limit", () => {
    expect(() => parseCsv('"abc', limits)).toThrow(CsvError);
    expect(() => parseCsv('ab"c', limits)).toThrow(CsvError);
    expect(() => parseCsv('"ab"c', limits)).toThrow(CsvError);
    expect(() => parseCsv("a\nb\nc", { ...limits, maxRows: 2 })).toThrow("too-many-rows");
    expect(() => parseCsv("a,b,c", { ...limits, maxColumns: 2 })).toThrow("too-many-columns");
    expect(() => parseCsv("x".repeat(51), limits)).toThrow("cell-too-long");
  });
});

describe("writing", () => {
  it("quotes only where needed", () => {
    expect(csvCell("plain")).toBe("plain");
    expect(csvCell('a "b"')).toBe('"a ""b"""');
    expect(csvCell("a,b")).toBe('"a,b"');
    expect(csvCell("a\nb")).toBe('"a\nb"');
  });

  it("puts a single quote before anything a spreadsheet would run", () => {
    for (const value of ["=1+1", "+1", "-1", "@SUM(A1)", "\tx", "\rx"]) expect(guardFormula(value)).toBe(`'${value}`);
    expect(guardFormula("safe = text")).toBe("safe = text");
    expect(csvLine(["=cmd", "ok"])).toBe("'=cmd,ok\r\n");
  });

  it("round-trips through the reader, apart from the guard", () => {
    const cells = ['a "q"', "x,y", "line\r\nbreak", "", "é"];
    expect(parseCsv(csvLine(cells), limits)).toEqual([cells]);
  });
});
