import { plainText } from "@/modules/fields/field-rules";
import type { RichText } from "@/modules/work-items/content";

/**
 * Full-text search rules that need no database (8.2, Phase 14 D9 to D12), adapted from the
 * Knowledge Hub's search rules.
 */

export const SEARCH_LANGUAGES = ["english", "simple"] as const;
export type SearchLanguage = (typeof SEARCH_LANGUAGES)[number];
export const SEARCH_LANGUAGE_LABELS: Record<SearchLanguage, string> = {
  english: 'English, matching forms of a word ("plans" finds "plan")',
  simple: "Exact words, for any other language",
};

export function isSearchLanguage(value: unknown): value is SearchLanguage {
  return typeof value === "string" && (SEARCH_LANGUAGES as readonly string[]).includes(value);
}

/** Enough of long text to find it by. PostgreSQL limits a vector to 1 MB. */
export const MAX_INDEXED = 200_000;

/** Rows per transaction when building or rebuilding entries (D12, D13). */
export const REINDEX_BATCH = 200;

const clean = (text: string) => text.replace(/[\p{C}\s]+/gu, " ").trim();

/** Text as it is indexed: one line, without control characters, cut to the limit. */
export function indexedText(text: string): string {
  return [...clean(text)].slice(0, MAX_INDEXED).join("");
}

/** The words of rich text, as indexed (D9). */
export function documentText(doc: RichText | null): string {
  return doc ? indexedText(plainText(doc)) : "";
}

/**
 * Words and the starts of words, for quick find (D24): each word must begin some word of the
 * summary. Only letters and digits reach the query, so nothing typed can break it.
 */
export function prefixQuery(value: string): string | undefined {
  const words = clean(value)
    .toLowerCase()
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter((word) => word !== "")
    .slice(0, 10);
  if (words.length === 0) return undefined;
  return words.map((word) => `'${word}':*`).join(" & ");
}

export const QUICK_FIND_LIMIT = 5;
export const MAX_QUICK_FIND = 200;
