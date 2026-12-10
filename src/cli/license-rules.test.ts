import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { isLicenseAllowed, noticesList, productionPackages } from "./license-rules";

describe("isLicenseAllowed (Phase 22 D14)", () => {
  it("allows permissive and AGPL-compatible licenses", () => {
    for (const id of ["MIT", "Apache-2.0", "ISC", "BSD-3-Clause", "0BSD", "LGPL-3.0-or-later", "CC-BY-4.0"]) {
      expect(isLicenseAllowed(id)).toBe(true);
    }
  });

  it("refuses licenses that can't ship with AGPL-3.0, and missing ones", () => {
    for (const id of ["GPL-2.0-only", "SSPL-1.0", "BUSL-1.1", "CC-BY-NC-4.0", "UNLICENSED", "SEE LICENSE IN LICENSE", "", undefined]) {
      expect(isLicenseAllowed(id)).toBe(false);
    }
  });

  it("needs one allowed side of an OR and both sides of an AND", () => {
    expect(isLicenseAllowed("(MIT OR GPL-2.0-only)")).toBe(true);
    expect(isLicenseAllowed("Apache-2.0 AND LGPL-3.0-or-later AND MIT")).toBe(true);
    expect(isLicenseAllowed("MIT AND SSPL-1.0")).toBe(false);
    expect(isLicenseAllowed("(MIT AND SSPL-1.0) OR BUSL-1.1")).toBe(false);
    expect(isLicenseAllowed("SSPL-1.0 OR (MIT AND ISC)")).toBe(true);
  });

  it("refuses malformed expressions", () => {
    for (const expression of ["(MIT", "MIT)", "MIT OR", "AND MIT", "MIT MIT", "()"]) {
      expect(isLicenseAllowed(expression)).toBe(false);
    }
  });
});

describe("productionPackages", () => {
  it("skips the root and development packages and dedupes by name and version", () => {
    const packages = productionPackages({
      packages: {
        "": { version: "1.0.0" },
        "node_modules/b": { version: "2.0.0", license: "MIT" },
        "node_modules/a/node_modules/b": { version: "2.0.0", license: "MIT" },
        "node_modules/@scope/a": { version: "1.0.0", license: "ISC" },
        "node_modules/tool": { version: "1.0.0", license: "MIT", dev: true },
        "node_modules/maybe": { version: "1.0.0", license: "MIT", devOptional: true },
      },
    });
    expect(packages).toEqual([
      { name: "@scope/a", version: "1.0.0", license: "ISC" },
      { name: "b", version: "2.0.0", license: "MIT" },
    ]);
  });

  it("finds every package this product ships allowed", () => {
    const lock = JSON.parse(readFileSync("package-lock.json", "utf8"));
    const refused = productionPackages(lock).filter((item) => !isLicenseAllowed(item.license));
    expect(refused).toEqual([]);
  });

  it("matches the committed THIRD-PARTY-NOTICES.md (run npm run licenses to update it)", () => {
    const lock = JSON.parse(readFileSync("package-lock.json", "utf8"));
    const committed = readFileSync("THIRD-PARTY-NOTICES.md", "utf8").replaceAll("\r\n", "\n");
    expect(committed).toBe(noticesList(productionPackages(lock), "Auralith Project Hub"));
  });
});
