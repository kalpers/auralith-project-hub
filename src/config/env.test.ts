import { describe, expect, it } from "vitest";

import { parseEnv } from "./env";
import { assertSafeTestDatabaseUrl } from "./test-database-url";

const valid = {
  DATABASE_URL: "postgresql://user:secret-value@127.0.0.1:5434/auralith_projects",
  APP_BASE_URL: "http://127.0.0.1:3200",
  APP_SECRET: Buffer.alloc(32, 1).toString("base64"),
};

describe("parseEnv", () => {
  it("accepts valid values and applies defaults", () => {
    const env = parseEnv(valid);
    expect(env).toMatchObject({ ...valid, NODE_ENV: "development", SMTP_PORT: 587, SMTP_SECURE: "false" });
    expect(env.SMTP_HOST).toBeUndefined();
  });

  it.each(["DATABASE_URL", "APP_BASE_URL", "APP_SECRET"])("refuses a missing %s", (name) => {
    expect(() => parseEnv({ ...valid, [name]: undefined })).toThrow(name);
  });

  it.each([
    ["DATABASE_URL", "mysql://user@localhost/auralith_projects"],
    ["APP_BASE_URL", "not a url"],
    ["TEST_DATABASE_URL", "ftp://127.0.0.1/auralith_projects_test"],
    ["NODE_ENV", "staging"],
    ["APP_SECRET", "change_me"],
    ["APP_SECRET", Buffer.alloc(31).toString("base64")],
    ["SMTP_PORT", "70000"],
    ["SMTP_SECURE", "maybe"],
  ])("refuses a malformed %s", (name, value) => {
    expect(() => parseEnv({ ...valid, [name]: value })).toThrow(name);
  });

  it("treats empty SMTP values as email off", () => {
    const env = parseEnv({ ...valid, SMTP_HOST: "", SMTP_PORT: "", SMTP_SECURE: "" });
    expect(env).toMatchObject({ SMTP_HOST: undefined, SMTP_PORT: 587, SMTP_SECURE: "false" });
  });

  it.each([
    [{ SMTP_HOST: "mail.example.com" }, "SMTP_FROM"],
    [{ SMTP_USER: "user" }, "SMTP_PASSWORD"],
  ])("refuses incomplete SMTP settings %j", (values, name) => {
    expect(() => parseEnv({ ...valid, ...values })).toThrow(name);
  });

  it("checks the owner's URLs are database URLs, and treats an empty one as unset", () => {
    expect(() => parseEnv({ ...valid, MIGRATION_DATABASE_URL: "mysql://x@y/z" })).toThrow("MIGRATION_DATABASE_URL");
    expect(() => parseEnv({ ...valid, TEST_MIGRATION_DATABASE_URL: "x" })).toThrow("TEST_MIGRATION_DATABASE_URL");
    expect(parseEnv({ ...valid, MIGRATION_DATABASE_URL: "" }).MIGRATION_DATABASE_URL).toBeUndefined();
  });

  it("never puts values in the error", () => {
    let message = "";
    try {
      parseEnv({ ...valid, DATABASE_URL: "mysql://u:secret-value@h/d" });
    } catch (error) {
      message = String(error);
    }
    expect(message).toContain("DATABASE_URL");
    expect(message).not.toContain("secret-value");
  });
});

describe("assertSafeTestDatabaseUrl", () => {
  it("accepts a loopback database ending in _test", () => {
    expect(() =>
      assertSafeTestDatabaseUrl("postgresql://u:p@127.0.0.1:5434/auralith_projects_test"),
    ).not.toThrow();
  });

  it.each([
    "postgresql://u:p@db.example.com/auralith_projects_test",
    "postgresql://u:p@127.0.0.1/auralith_projects",
    "postgresql://u:p@127.0.0.1/auralith_projects_test?host=db.example.com",
  ])("refuses %s", (url) => {
    expect(() => assertSafeTestDatabaseUrl(url)).toThrow();
  });
});
