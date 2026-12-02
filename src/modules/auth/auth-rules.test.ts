import { Secret } from "otpauth";
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@/config/env", () => ({
  getEnv: () => ({ APP_SECRET: Buffer.alloc(32, 7).toString("base64") }),
}));

import { permissionsForRoles } from "@/modules/permissions/organization-permissions";

import { linkHours, linkPath } from "./account-links";
import { lockMinutes } from "./lockout";
import { hashPassword, verifyPassword } from "./password-hash";
import { assertPasswordAllowed, checkPassword } from "./password-rules";
import {
  createRecoveryCode,
  createToken,
  decryptForUser,
  deriveKey,
  encryptForUser,
  hashRecoveryCode,
  hashToken,
} from "./secrets";
import { matchTimeStep } from "./two-step";

const user = { email: "jordan.lee@example.com", name: "Jordan Lee" };

describe("password rules", () => {
  it.each([
    ["short-pass1", "too_short"],
    ["x".repeat(129), "too_long"],
    ["PasswordPassword", "common"],
    ["jordan.lee@example.com", "personal"],
    ["jordanlee123", "personal"],
    ["AuralithProjects1", "personal"],
    ["auralith-projects-2026", "personal"],
    ["Auralith Project Hub", "personal"],
  ])("refuses %s", (password, reason) => {
    expect(checkPassword(password, user)).toBe(reason);
  });

  it.each(["correct horse battery", "ünïcödé wörds!", "x9".repeat(64)])("accepts %s", (password) => {
    expect(checkPassword(password, user)).toBeUndefined();
  });

  it("counts characters, not code units", () => {
    expect(checkPassword("😀".repeat(11), user)).toBe("too_short");
  });

  it("throws a validation error with the reason only", () => {
    expect(() => assertPasswordAllowed("short", user)).toThrow("The request is not valid.");
  });
});

describe("password hashing", () => {
  it("verifies, and salts each hash", async () => {
    const first = await hashPassword("correct horse battery");
    expect(await verifyPassword("correct horse battery", first)).toBe(true);
    expect(await verifyPassword("correct horse batterz", first)).toBe(false);
    expect(await hashPassword("correct horse battery")).not.toBe(first);
    expect(first).toMatch(/^argon2id\$m=19456,t=2,p=1\$/);
  });

  it("treats the same text in different Unicode forms alike", async () => {
    const stored = await hashPassword("café au lait please");
    expect(await verifyPassword("café au lait please", stored)).toBe(true);
  });

  it("returns false with no stored hash, and refuses an unreadable one", async () => {
    expect(await verifyPassword("anything", null)).toBe(false);
    await expect(verifyPassword("anything", "plain")).rejects.toThrow();
  });

  it("finishes many at once", async () => {
    const stored = await hashPassword("correct horse battery");
    const results = await Promise.all(
      Array.from({ length: 12 }, () => verifyPassword("correct horse battery", stored)),
    );
    expect(results.every(Boolean)).toBe(true);
  });
});

it("doubles locks up to a day", () => {
  expect([1, 2, 3, 7, 8, 50].map(lockMinutes)).toEqual([15, 30, 60, 960, 1440, 1440]);
});

it("sets link lifetimes and keeps tokens in the fragment", () => {
  expect(linkHours("invitation", "email")).toBe(168);
  expect(linkHours("reset", "email")).toBe(1);
  expect(linkHours("reset", "shown")).toBe(24);
  expect(linkPath("reset", "abc")).toBe("/reset/complete#abc");
});

describe("two-step codes", () => {
  // RFC 6238 appendix B, SHA-1, last six of the eight digits.
  let secret: string;
  beforeAll(() => {
    secret = Secret.fromUTF8("12345678901234567890").base32;
  });

  it.each([
    [59, "287082"],
    [1111111109, "081804"],
    [1111111111, "050471"],
    [1234567890, "005924"],
    [2000000000, "279037"],
    [20000000000, "353130"],
  ])("matches the standard at %i seconds", (seconds, code) => {
    expect(matchTimeStep(secret, code, seconds * 1000)).toBe(Math.floor(seconds / 30));
  });

  it("allows one step either side only", () => {
    const at = 1111111111 * 1000;
    const step = Math.floor(1111111111 / 30);
    expect(matchTimeStep(secret, "050471", at + 30_000)).toBe(step);
    expect(matchTimeStep(secret, "050471", at - 30_000)).toBe(step);
    expect(matchTimeStep(secret, "050471", at + 60_000)).toBeUndefined();
  });

  it.each(["", "12345", "abcdef", "1234567"])("refuses %j", (code) => {
    expect(matchTimeStep(secret, code, 59_000)).toBeUndefined();
  });
});

describe("secrets", () => {
  it("encrypts for one user and detects changes", () => {
    const stored = encryptForUser("user-1", "SECRET");
    expect(stored).not.toContain("SECRET");
    expect(decryptForUser("user-1", stored)).toBe("SECRET");
    expect(() => decryptForUser("user-2", stored)).toThrow();
    const parts = stored.split(".");
    for (const index of [1, 2, 3]) {
      const changed = [...parts];
      const bytes = Buffer.from(changed[index], "base64url");
      bytes[0] ^= 1;
      changed[index] = bytes.toString("base64url");
      expect(() => decryptForUser("user-1", changed.join("."))).toThrow();
    }
    expect(() => decryptForUser("user-1", "v2.a.b.c")).toThrow("Unreadable");
  });

  it("derives a different key for each use", () => {
    expect(deriveKey("session").equals(deriveKey("two-step"))).toBe(false);
  });

  it("makes unguessable tokens and stores only their hash", () => {
    const { token, tokenHash } = createToken();
    expect(Buffer.from(token, "base64url")).toHaveLength(32);
    expect(tokenHash).toBe(hashToken(token));
    expect(tokenHash).not.toContain(token);
  });

  it("reads recovery codes however they are typed", () => {
    const code = createRecoveryCode();
    expect(code).toMatch(/^[a-z2-9]{4}(-[a-z2-9]{4}){3}$/);
    expect(hashRecoveryCode(` ${code.toUpperCase().replaceAll("-", " ")}`)).toBe(
      hashRecoveryCode(code),
    );
  });
});

it("gives permissions only through roles", () => {
  expect(permissionsForRoles([]).size).toBe(0);
  expect(permissionsForRoles(["admin"]).has("users.manage")).toBe(true);
});
