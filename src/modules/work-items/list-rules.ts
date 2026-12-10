import { MAX_LINK_PHRASE } from "./item-rules";

/** Limits for the organization's global lists (Phase 20 D7). */
export const MAX_LIST_NAME = 60;
export const MAX_PRIORITIES = 50;
export const MAX_RESOLUTIONS = 50;
export const MAX_LINK_TYPES = 100;

/** The lists organization admins edit here, as audit events and screens name them. */
export const GLOBAL_LISTS = ["priority", "resolution", "link-type"] as const;
export type GlobalList = (typeof GLOBAL_LISTS)[number];

const NO_CONTROL = /^[^\p{C}]*$/u;

function oneLine(input: string, max: number): string | null {
  const text = input.normalize("NFC").trim();
  if (text.length === 0 || text.length > max || !NO_CONTROL.test(text)) return null;
  return text;
}

/** A priority or resolution name: one line, 1 to 60 characters, or null. */
export function normalizeListName(input: string): string | null {
  return oneLine(input, MAX_LIST_NAME);
}

/** A link type's name or one of its phrases: one line, 1 to 40 characters, or null. */
export function normalizeLinkPhrase(input: string): string | null {
  return oneLine(input, MAX_LINK_PHRASE);
}

/** Where a list entry goes when it moves one place, among all entries by rank. */
export function neighbourRank(ranks: readonly number[], rank: number, direction: "up" | "down"): number | null {
  const sorted = [...ranks].sort((a, b) => a - b);
  const index = sorted.indexOf(rank);
  if (index < 0) return null;
  const other = sorted[direction === "up" ? index - 1 : index + 1];
  return other ?? null;
}
