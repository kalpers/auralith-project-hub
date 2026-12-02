import { describe, expect, it, vi } from "vitest";

vi.mock("@/config/runtime", () => ({
  appUrl: (path: string) => new URL(path, "http://127.0.0.1:3100").toString(),
}));

import { assertSameOrigin, safeReturnPath } from "./request-origin";

describe("safeReturnPath", () => {
  it.each(["/account", "/admin/users?x=1"])("keeps %s", (path) => {
    expect(safeReturnPath(path)).toBe(path);
  });

  it.each([
    undefined,
    "",
    "account",
    "//evil.example",
    "/\\evil.example",
    "\\\\evil.example",
    "https://evil.example",
    "javascript:alert(1)",
    "/\t/evil.example",
    "/ok\\..\\evil",
  ])("replaces %j", (path) => {
    expect(safeReturnPath(path)).toBe("/");
  });
});

describe("assertSameOrigin", () => {
  it("accepts this site only", () => {
    expect(() => assertSameOrigin(new Headers({ origin: "http://127.0.0.1:3100" }))).not.toThrow();
    for (const origin of ["http://evil.example", "null", "https://127.0.0.1:3100"]) {
      expect(() => assertSameOrigin(new Headers({ origin }))).toThrow();
    }
    expect(() => assertSameOrigin(new Headers())).toThrow();
  });
});
