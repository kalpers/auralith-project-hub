/**
 * Fractional rank keys (`README.md` 4, Phase 7 D15). A key is a base-62 fraction written as its
 * digits after the point: "V" is 31/62, "V1" is a little more. Keys are compared as plain bytes
 * (PostgreSQL `collate "C"`), never end in the smallest digit, so two different keys are never equal
 * in value, and order as strings exactly as they do as numbers. A move writes one key between its
 * two neighbours, so only the moved row changes.
 */
export const RANK_DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const BASE = RANK_DIGITS.length;

/** Past this length a move still saves, and the project's keys are spaced out again (D16). */
export const MAX_RANK_LENGTH = 64;

const VALID = /^[0-9A-Za-z]*[1-9A-Za-z]$/;

export function isRankKey(value: string): boolean {
  return value.length <= 1000 && VALID.test(value);
}

function digit(key: string, index: number): number {
  return index < key.length ? RANK_DIGITS.indexOf(key[index]) : 0;
}

/** Byte order, as `collate "C"` compares. */
export function compareRanks(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** A key strictly between `a` and `b`; null means the start or the end. */
export function rankBetween(a: string | null, b: string | null): string {
  if (a !== null && !isRankKey(a)) throw new Error("Invalid rank key");
  if (b !== null && !isRankKey(b)) throw new Error("Invalid rank key");
  if (a !== null && b !== null && compareRanks(a, b) >= 0) throw new Error("Rank keys out of order");
  return midpoint(a ?? "", b);
}

/** `a` < `b` as fractions; `a` may be empty (zero) and `b` null (one). */
function midpoint(a: string, b: string | null): string {
  if (b !== null) {
    // Digits they share (a padded with zeros) stay as they are.
    let shared = 0;
    while (shared < b.length && digit(a, shared) === digit(b, shared)) shared += 1;
    if (shared > 0) return b.slice(0, shared) + midpoint(a.slice(shared), b.slice(shared));
  }
  const low = digit(a, 0);
  const high = b === null ? BASE : digit(b, 0);
  if (high - low > 1) return RANK_DIGITS[Math.round((low + high) / 2)];
  // Neighbouring first digits. b's first digit alone is above a and below the rest of b.
  if (b !== null && b.length > 1) return b[0];
  return RANK_DIGITS[low] + midpoint(a.slice(1), null);
}

/** `count` keys, evenly spaced and short, in order, each after `prefix`. */
export function spacedRanks(count: number, prefix = ""): string[] {
  return Array.from({ length: Math.max(0, count) }, (_, index) => spacedRank(index + 1, count, prefix));
}

/** The `position`th (from 1) of `count` evenly spaced keys after `prefix`, as `spacedRanks` gives. */
export function spacedRank(position: number, count: number, prefix = ""): string {
  if (position < 1 || position > count) throw new Error("Position out of range");
  let width = 1;
  while (BASE ** width < (count + 1) * 4) width += 1;
  const step = BASE ** width / (count + 1);
  return prefix + fixedKey(Math.round(position * step), width);
}

/** A whole number below BASE^width as `width` digits, without trailing zeros. */
export function fixedKey(value: number, width: number): string {
  let text = "";
  let rest = value;
  for (let index = 0; index < width; index += 1) {
    text = RANK_DIGITS[rest % BASE] + text;
    rest = Math.floor(rest / BASE);
  }
  const trimmed = text.replace(/0+$/, "");
  if (!trimmed) throw new Error("A rank key can't be zero");
  return trimmed;
}
