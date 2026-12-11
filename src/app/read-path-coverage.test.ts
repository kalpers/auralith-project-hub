import { globSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

/**
 * Every screen and API route reaches data only through reads the permission matrix exercises
 * (`CLAUDE.md`: every new read path joins the permission matrix; Phase 21 D14c).
 *
 * For each `page.tsx` and `route.ts`, this follows its imports from `@/modules/*`, `@/workflows/*`
 * and the page loaders in `@/http/page-data`, `@/http/live-response` and `@/http/upload-route`, and
 * requires each function it finds to be called in a matrix test. A screen or route that reaches no
 * data must be listed in NO_DATA with the reason.
 */

const MATRIX_FILES = globSync("tests/integration/permissions/*.test.ts");
const HTTP_HELPERS = ["src/http/page-data.ts", "src/http/live-response.ts", "src/http/upload-route.ts"];

/** Screens and routes that reach no protected data, and why. */
const NO_DATA: Record<string, string> = {
  "src/app/api/auth/[...nextauth]/route.ts": "sign-in itself (README 1)",
  "src/app/api/health/route.ts": "health check, public (README 1)",
  "src/app/api/integrations/github/webhook/route.ts":
    "GitHub's signed deliveries, written and never read back to the sender (Phase 23 C2); checked by the code-hosts tests",
  "src/app/invitation/page.tsx": "invitation link, public (README 1); checked by the account tests",
  "src/app/reset/page.tsx": "password reset, public (README 1)",
  "src/app/reset/complete/page.tsx": "password reset, public (README 1)",
  "src/app/sign-in/page.tsx": "sign-in, public (README 1)",
  "src/app/two-step-setup/page.tsx": "own account during setup, covered by getMyAccount in the account matrix",
  "src/app/account/page.tsx": "own account from requirePageAccount, covered by getMyAccount in the account matrix",
};

/** Imports that hold no protected read: pure rules, parsing, helpers that take no actor. */
const NOT_READS = new Set([
  "getDatabase",
  "notFound",
  "redirect",
  "parseItemKey",
  "parseBoardView",
  "LIST_SORTS",
  "decodeCursor",
  "parseAuditFilter",
  "loadForPage",
  "pageKey",
  "pageId",
  "pageText",
  "pageSort",
  // Text and parsing helpers.
  "noticeText",
  "imageIdsIn",
  "retentionRows",
  // Sign-in's own options (README 1).
  "createAuthOptions",
  // The hub itself; the stream's read is openLiveTopic, which the matrix calls.
  "getLiveHub",
  // GitHub's signed webhook receiver (README 1, Phase 23 C2): it only stores what GitHub sent and
  // answers with an outcome, never with stored data. Its checks are in the GitHub integration tests.
  "receiveDelivery",
]);

function namedImports(source: string, from: RegExp): string[] {
  const names: string[] = [];
  for (const match of source.matchAll(/import\s+(type\s+)?\{([^}]*)\}\s+from\s+"([^"]+)"/g)) {
    if (match[1] || !from.test(match[3])) continue;
    for (const part of match[2].split(",")) {
      const trimmed = part.trim();
      if (!trimmed || trimmed.startsWith("type ")) continue;
      names.push(trimmed.split(/\s+as\s+/)[0].trim());
    }
  }
  return names;
}

const DATA_MODULE = /^@\/(modules|workflows)\/(?!.*-rules$)/;

/** What each exported helper in the HTTP folder calls from the modules. */
function helperReads(): Map<string, string[]> {
  const reads = new Map<string, string[]>();
  for (const file of HTTP_HELPERS) {
    const source = readFileSync(file, "utf8");
    const imported = namedImports(source, DATA_MODULE).filter((name) => !NOT_READS.has(name));
    // Split at each top-level export; each piece is one helper's body.
    const pieces = source.split(/\nexport (?:const|async function|function) /).slice(1);
    for (const piece of pieces) {
      const name = /^(\w+)/.exec(piece)?.[1];
      if (!name) continue;
      // A helper that calls the private `administeredProject` reads what it reads.
      const body = piece.includes("administeredProject(")
        ? `${piece} getProject( listProjectAccessRequests(`
        : piece;
      reads.set(name, imported.filter((read) => new RegExp(`\\b${read}\\(`).test(body)));
    }
  }
  return reads;
}

function readsOf(file: string, helpers: Map<string, string[]>): string[] {
  const source = readFileSync(file, "utf8");
  const direct = namedImports(source, DATA_MODULE).filter((name) => !NOT_READS.has(name));
  const viaHelpers = namedImports(source, /^@\/http\/(page-data|live-response|upload-route)$/).flatMap(
    (name) => helpers.get(name) ?? [],
  );
  return [...new Set([...direct, ...viaHelpers])].filter((name) => /^[a-z]/.test(name));
}

describe("read paths", () => {
  const matrix = MATRIX_FILES.map((file) => readFileSync(file, "utf8")).join("\n");
  const helpers = helperReads();
  const files = globSync("src/app/**/{page.tsx,route.ts}").map((file) => file.replaceAll("\\", "/"));

  it("are found", () => {
    expect(MATRIX_FILES.length).toBeGreaterThanOrEqual(3);
    expect(files.length).toBeGreaterThan(60);
    expect(helpers.get("loadItemPage")).toEqual(expect.arrayContaining(["getItem", "listComments"]));
  });

  it("each screen and route reads only through reads the permission matrix calls", () => {
    const uncovered: string[] = [];
    const noReads: string[] = [];
    for (const file of files) {
      const reads = readsOf(file, helpers);
      if (reads.length === 0) {
        if (!(file in NO_DATA)) noReads.push(file);
        continue;
      }
      for (const read of reads) {
        if (!new RegExp(`\\b${read}\\(`).test(matrix)) uncovered.push(`${file}: ${read}`);
      }
    }
    expect(uncovered).toEqual([]);
    expect(noReads).toEqual([]);
  });

  it("lists no screen as reading nothing when it does", () => {
    const wrong = Object.keys(NO_DATA).filter((file) => !files.includes(file) || readsOf(file, helpers).length > 0);
    expect(wrong).toEqual([]);
  });
});
