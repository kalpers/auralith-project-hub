import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Rules for the GitHub integration (Phase 23) that need no database or network: finding item keys
 * in GitHub text (D8), checking webhook signatures (C2), which links may be shown (D12), and the
 * limits on what is kept (D11).
 */

/** Keys taken from one commit message, branch name or pull request (D8). */
export const MAX_KEYS_PER_SOURCE = 20;
/** What is kept of GitHub's text (D11). */
export const MAX_COMMIT_MESSAGE = 1000;
export const MAX_TITLE = 300;
export const MAX_PERSON_NAME = 200;
export const MAX_LOGIN = 100;
export const MAX_BRANCH = 255;
export const MAX_REPOSITORY_NAME = 200;
export const MAX_URL = 500;
/** Webhook bodies over this are refused (D23). */
export const MAX_WEBHOOK_BYTES = 5 * 1024 * 1024;
/** Commits fetched for one push that GitHub cut short (D24). */
export const MAX_PUSH_COMMITS = 10_000;
/** GitHub's webhook lists at most this many commits; a full list may be cut short (D24). */
export const WEBHOOK_COMMIT_LIMIT = 2048;
/** How far back connecting a repository, or "Sync again", reads (D5). */
export const CATCH_UP_DAYS = 90;
/** "Sync again" at most this often per repository (D5). */
export const SYNC_INTERVAL_MINUTES = 10;
/** Commits shown on an item at first, and per "Show more" (D15). */
export const COMMITS_SHOWN = 20;
export const MAX_COMMITS_SHOWN = 1000;

export const PULL_REQUEST_STATES = ["open", "draft", "merged", "closed"] as const;
export type PullRequestState = (typeof PULL_REQUEST_STATES)[number];

export const DELIVERY_STATUSES = ["pending", "processed", "ignored", "failed"] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

export type FoundKey = { projectKey: string; number: number; key: string };

// A project key (2 to 10 letters), a dash and a number, not inside a longer word or number.
const KEY_PATTERN = /(?<![A-Za-z0-9])([A-Za-z]{2,10})-([1-9]\d{0,8})(?![A-Za-z0-9])/g;

/**
 * The item keys named in some text, in the order first seen, without repeats, upper-cased, at most
 * MAX_KEYS_PER_SOURCE (D8). Case is ignored, so `feature/web-123-login` names WEB-123.
 */
export function findKeys(...texts: (string | null | undefined)[]): FoundKey[] {
  const found = new Map<string, FoundKey>();
  for (const text of texts) {
    if (!text) continue;
    for (const match of text.matchAll(KEY_PATTERN)) {
      const projectKey = match[1].toUpperCase();
      const number = Number(match[2]);
      const key = `${projectKey}-${number}`;
      if (!found.has(key)) found.set(key, { projectKey, number, key });
      if (found.size >= MAX_KEYS_PER_SOURCE) return [...found.values()];
    }
  }
  return [...found.values()];
}

/**
 * Text from GitHub as it is kept: control characters other than tabs and line breaks removed, line
 * breaks made plain, cut to a number of characters (not UTF-16 units) and trimmed.
 */
export function clip(text: string, max: number): string {
  const cleaned = text.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, "");
  return Array.from(cleaned).slice(0, max).join("").trim();
}

/** The first line of a commit message, for the panel's list. */
export function firstLine(message: string): string {
  const line = message.split("\n", 1)[0];
  return line.trim() || "(no message)";
}

/**
 * The state shown for a pull request (D11): merged and closed are told apart, and a draft is open
 * but not ready.
 */
export function pullRequestState(pull: { state: string; draft?: boolean | null; merged?: boolean | null; mergedAt?: string | null }): PullRequestState {
  if (pull.merged || pull.mergedAt) return "merged";
  if (pull.state === "closed") return "closed";
  return pull.draft ? "draft" : "open";
}

/**
 * Whether a webhook body was signed with the secret (C2). Compares in constant time, and accepts only
 * GitHub's `sha256=` header.
 */
export function isSignedBy(secret: string, body: Uint8Array, header: string | null): boolean {
  if (!header || !header.startsWith("sha256=")) return false;
  const given = header.slice("sha256=".length);
  if (!/^[0-9a-f]{64}$/.test(given)) return false;
  const expected = createHmac("sha256", secret).update(body).digest();
  return timingSafeEqual(expected, Buffer.from(given, "hex"));
}

/** The signature header GitHub would send for this body. For tests and the fake GitHub server. */
export function signatureFor(secret: string, body: Uint8Array | string): string {
  return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
}

/**
 * A link from GitHub as it may be shown (D12): only an address on GitHub's own web host, with the
 * same scheme, no user name or password, cut to MAX_URL. Anything else is null and isn't shown.
 */
export function safeGitHubLink(value: string | null | undefined, webUrl: string): string | null {
  if (!value || value.length > MAX_URL) return null;
  let link: URL;
  let base: URL;
  try {
    link = new URL(value);
    base = new URL(webUrl);
  } catch {
    return null;
  }
  if (link.protocol !== base.protocol || link.host !== base.host) return null;
  if (link.username || link.password) return null;
  const prefix = base.pathname.replace(/\/+$/, "");
  if (prefix && link.pathname !== prefix && !link.pathname.startsWith(`${prefix}/`)) return null;
  return link.toString();
}

/**
 * A branch name to copy for an item (D16): its key, then a few words of its summary in lower case,
 * such as `WEB-123-fix-the-sign-in-page`.
 */
export function suggestedBranchName(key: string, summary: string): string {
  const words = summary
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
  let slug = "";
  for (const word of words) {
    const next = slug ? `${slug}-${word}` : word;
    if (next.length > 40) break;
    slug = next;
  }
  return slug ? `${key}-${slug}` : key;
}

/** The branch a push or ref event names, or null for a tag or anything else. */
export function branchOfRef(ref: string, refType?: string): string | null {
  if (refType !== undefined) return refType === "branch" ? ref : null;
  return ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : null;
}

/** Whether "Sync again" may run now, given when it last was asked for (D5). */
export function maySyncAgain(lastRequestedAt: Date | null, now: Date): boolean {
  return !lastRequestedAt || now.getTime() - lastRequestedAt.getTime() >= SYNC_INTERVAL_MINUTES * 60_000;
}
