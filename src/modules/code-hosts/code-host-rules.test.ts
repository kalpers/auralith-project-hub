import { describe, expect, it } from "vitest";

import {
  branchOfRef,
  clip,
  findKeys,
  firstLine,
  isSignedBy,
  MAX_KEYS_PER_SOURCE,
  maySyncAgain,
  pullRequestState,
  safeGitHubLink,
  signatureFor,
  suggestedBranchName,
} from "./code-host-rules";

describe("findKeys (D8)", () => {
  it("finds keys in commit messages, branch names and titles, ignoring case", () => {
    expect(findKeys("WEB-12 fix the sign-in page").map((key) => key.key)).toEqual(["WEB-12"]);
    expect(findKeys("feature/web-123-login").map((key) => key.key)).toEqual(["WEB-123"]);
    expect(findKeys("Fixes ops-4 and OPS-4, then API-7.").map((key) => key.key)).toEqual(["OPS-4", "API-7"]);
    expect(findKeys("[WEB-1](link) (APP-22)").map((key) => key.key)).toEqual(["WEB-1", "APP-22"]);
  });

  it("splits a key into its project key and number", () => {
    expect(findKeys("Closes WEB-123")).toEqual([{ projectKey: "WEB", number: 123, key: "WEB-123" }]);
  });

  it("ignores keys inside longer words or numbers, and impossible keys", () => {
    expect(findKeys("XWEB1-2 AWEB-12B WEB-0 WEB-012 W-1 ABCDEFGHIJK-1 WEB-1234567890")).toEqual([]);
    expect(findKeys("v2WEB-3")).toEqual([]);
  });

  it("takes at most 20 keys from one source", () => {
    const text = Array.from({ length: 30 }, (_, index) => `WEB-${index + 1}`).join(" ");
    expect(findKeys(text)).toHaveLength(MAX_KEYS_PER_SOURCE);
  });

  it("reads several texts in order without repeats", () => {
    expect(findKeys("WEB-1 title", null, "web-1-branch", undefined, "OPS-2").map((key) => key.key)).toEqual([
      "WEB-1",
      "OPS-2",
    ]);
  });
});

describe("clip (D11)", () => {
  it("removes control characters, makes line breaks plain and cuts by characters", () => {
    expect(clip("a\r\nb\u0000c\u001b[31m", 100)).toBe("a\nbc[31m");
    expect(clip("😀😀😀", 2)).toBe("😀😀");
    expect(clip("  padded  ", 100)).toBe("padded");
  });

  it("gives the first line of a message, or a placeholder", () => {
    expect(firstLine("WEB-1 title\n\nbody")).toBe("WEB-1 title");
    expect(firstLine("\nbody")).toBe("(no message)");
  });
});

describe("pullRequestState", () => {
  it("tells merged, closed, draft and open apart", () => {
    expect(pullRequestState({ state: "closed", merged: true })).toBe("merged");
    expect(pullRequestState({ state: "closed", mergedAt: "2026-12-01T00:00:00Z" })).toBe("merged");
    expect(pullRequestState({ state: "closed", merged: false })).toBe("closed");
    expect(pullRequestState({ state: "open", draft: true })).toBe("draft");
    expect(pullRequestState({ state: "open" })).toBe("open");
  });
});

describe("webhook signatures (C2)", () => {
  const secret = "a-webhook-secret-of-some-length";
  const body = Buffer.from('{"zen":"Keep it logically awesome."}');

  it("accepts GitHub's sha256 signature of the exact body", () => {
    expect(isSignedBy(secret, body, signatureFor(secret, body))).toBe(true);
  });

  it("refuses a missing, malformed, old-style or wrong signature, or a changed body", () => {
    expect(isSignedBy(secret, body, null)).toBe(false);
    expect(isSignedBy(secret, body, "sha256=xyz")).toBe(false);
    expect(isSignedBy(secret, body, signatureFor(secret, body).replace("sha256=", "sha1="))).toBe(false);
    expect(isSignedBy(secret, body, signatureFor("another-secret-entirely", body))).toBe(false);
    expect(isSignedBy(secret, Buffer.from(`${body} `), signatureFor(secret, body))).toBe(false);
  });
});

describe("safeGitHubLink (D12)", () => {
  const web = "https://github.com";

  it("keeps links on GitHub's own web host", () => {
    expect(safeGitHubLink("https://github.com/acme/web/pull/4", web)).toBe("https://github.com/acme/web/pull/4");
  });

  it("drops other hosts, schemes, credentials and overlong links", () => {
    expect(safeGitHubLink("https://evil.example/acme", web)).toBeNull();
    expect(safeGitHubLink("https://github.com.evil.example/acme", web)).toBeNull();
    expect(safeGitHubLink("javascript:alert(1)", web)).toBeNull();
    expect(safeGitHubLink("http://github.com/acme", web)).toBeNull();
    expect(safeGitHubLink("https://user:pass@github.com/acme", web)).toBeNull();
    expect(safeGitHubLink(`https://github.com/${"a".repeat(600)}`, web)).toBeNull();
    expect(safeGitHubLink(null, web)).toBeNull();
    expect(safeGitHubLink("not a url", web)).toBeNull();
  });

  it("keeps a GitHub Enterprise Server address under its own path", () => {
    const server = "https://code.example.com/git";
    expect(safeGitHubLink("https://code.example.com/git/acme/web", server)).toBe("https://code.example.com/git/acme/web");
    expect(safeGitHubLink("https://code.example.com/other", server)).toBeNull();
  });
});

describe("suggestedBranchName (D16)", () => {
  it("starts with the key and adds a few words of the summary", () => {
    expect(suggestedBranchName("WEB-12", "Fix the sign-in page!")).toBe("WEB-12-fix-the-sign-in-page");
    expect(suggestedBranchName("WEB-12", "Crème brûlée café")).toBe("WEB-12-creme-brulee-cafe");
    expect(suggestedBranchName("WEB-12", "日本語")).toBe("WEB-12");
  });

  it("keeps the words to 40 characters, whole words only", () => {
    const name = suggestedBranchName("WEB-1", "one two three four five six seven eight nine ten eleven");
    expect(name.length - "WEB-1-".length).toBeLessThanOrEqual(40);
    expect(name.endsWith("-")).toBe(false);
  });
});

describe("branchOfRef", () => {
  it("names branches and leaves out tags", () => {
    expect(branchOfRef("refs/heads/feature/WEB-1")).toBe("feature/WEB-1");
    expect(branchOfRef("refs/tags/v1.0.0")).toBeNull();
    expect(branchOfRef("WEB-1", "branch")).toBe("WEB-1");
    expect(branchOfRef("v1", "tag")).toBeNull();
  });
});

describe("maySyncAgain (D5)", () => {
  it("allows a sync once every 10 minutes", () => {
    const now = new Date("2026-12-11T12:00:00Z");
    expect(maySyncAgain(null, now)).toBe(true);
    expect(maySyncAgain(new Date("2026-12-11T11:51:00Z"), now)).toBe(false);
    expect(maySyncAgain(new Date("2026-12-11T11:50:00Z"), now)).toBe(true);
  });
});
