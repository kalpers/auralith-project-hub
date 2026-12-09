/**
 * CSV reading and writing (Phase 19 D23). RFC 4180: comma separated, double quotes, quotes doubled,
 * line breaks allowed inside quotes. Reading takes CRLF, LF or CR and an optional byte order mark.
 * Writing uses CRLF and a byte order mark, so spreadsheets read it as UTF-8.
 */

export const CSV_BOM = "﻿";

export class CsvError extends Error {
  constructor(readonly code: "unclosed-quote" | "stray-quote" | "too-many-rows" | "too-many-columns" | "cell-too-long") {
    super(code);
    this.name = "CsvError";
  }
}

export type CsvLimits = { maxRows: number; maxColumns: number; maxCellLength: number };

/** Every row of the text, the header included. Blank lines are skipped. Throws `CsvError`. */
export function parseCsv(input: string, limits: CsvLimits): string[][] {
  const text = input.startsWith(CSV_BOM) ? input.slice(1) : input;
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let wasQuoted = false;
  let started = false;

  const endCell = () => {
    if (cell.length > limits.maxCellLength) throw new CsvError("cell-too-long");
    row.push(cell);
    if (row.length > limits.maxColumns) throw new CsvError("too-many-columns");
    cell = "";
    wasQuoted = false;
  };
  const endRow = () => {
    endCell();
    // A line with nothing on it is not a row.
    if (!(row.length === 1 && row[0] === "" && !started)) rows.push(row);
    if (rows.length > limits.maxRows) throw new CsvError("too-many-rows");
    row = [];
    started = false;
  };

  for (let at = 0; at < text.length; at += 1) {
    const char = text[at];
    if (quoted) {
      if (char === '"') {
        if (text[at + 1] === '"') {
          cell += '"';
          at += 1;
        } else quoted = false;
      } else cell += char;
      continue;
    }
    if (char === '"') {
      // A quote opens a cell only at its start.
      if (cell !== "" || wasQuoted) throw new CsvError("stray-quote");
      quoted = true;
      wasQuoted = true;
      started = true;
    } else if (char === ",") {
      started = true;
      endCell();
    } else if (char === "\r" || char === "\n") {
      if (char === "\r" && text[at + 1] === "\n") at += 1;
      endRow();
    } else {
      if (wasQuoted) throw new CsvError("stray-quote");
      cell += char;
      started = true;
    }
  }
  if (quoted) throw new CsvError("unclosed-quote");
  if (started || cell !== "" || row.length > 0) endRow();
  return rows;
}

const FORMULA_START = /^[=+\-@\t\r]/;

/**
 * A cell safe to open in a spreadsheet (Phase 19 C3): one that would start a formula gets a single
 * quote in front.
 */
export function guardFormula(value: string): string {
  return FORMULA_START.test(value) ? `'${value}` : value;
}

/** One cell as CSV, quoted when it holds a comma, quote or line break. */
export function csvCell(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

/** One row of cells, guarded against formulas (`guard: false` for cells that are not user text). */
export function csvLine(cells: readonly string[], guard = true): string {
  return cells.map((cell) => csvCell(guard ? guardFormula(cell) : cell)).join(",") + "\r\n";
}
