import { describe, expect, it } from "vitest";

import { parseEnv } from "./env";
import { assertSafeTestDatabaseUrl } from "./test-database-url";

const valid = {
  DATABASE_URL: "postgresql://user:secret-value@127.0.0.1:5434/auralith_projects",
  APP_BASE_URL: "http://127.0.0.1:3200",
  APP_SECRET: Buffer.alloc(32, 1).toString("base64"),
  FILE_DIRECTORY: ".local/files",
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

  it("turns GitHub on only with all three of its settings (Phase 23 D3)", () => {
    expect(parseEnv(valid).GITHUB_APP_ID).toBeUndefined();
    expect(parseEnv(valid)).toMatchObject({
      GITHUB_API_URL: "https://api.github.com",
      GITHUB_WEB_URL: "https://github.com",
    });
    const github = {
      GITHUB_APP_ID: "12345",
      GITHUB_APP_PRIVATE_KEY_FILE: ".local/github-app.pem",
      GITHUB_WEBHOOK_SECRET: "a-webhook-secret-of-some-length",
    };
    expect(parseEnv({ ...valid, ...github }).GITHUB_APP_ID).toBe("12345");
    for (const name of Object.keys(github)) {
      expect(() => parseEnv({ ...valid, ...github, [name]: "" })).toThrow(name);
    }
    expect(() => parseEnv({ ...valid, ...github, GITHUB_APP_ID: "app" })).toThrow("GITHUB_APP_ID");
    expect(() => parseEnv({ ...valid, ...github, GITHUB_WEBHOOK_SECRET: "short" })).toThrow("GITHUB_WEBHOOK_SECRET");
    expect(() => parseEnv({ ...valid, GITHUB_API_URL: "ftp://x" })).toThrow("GITHUB_API_URL");
  });

  it("checks the owner's URLs are database URLs, and treats an empty one as unset", () => {
    expect(() => parseEnv({ ...valid, MIGRATION_DATABASE_URL: "mysql://x@y/z" })).toThrow("MIGRATION_DATABASE_URL");
    expect(() => parseEnv({ ...valid, TEST_MIGRATION_DATABASE_URL: "x" })).toThrow("TEST_MIGRATION_DATABASE_URL");
    expect(parseEnv({ ...valid, MIGRATION_DATABASE_URL: "" }).MIGRATION_DATABASE_URL).toBeUndefined();
  });

  it("keeps files on disk by default, outside served folders (Phase 11 D3)", () => {
    expect(parseEnv(valid)).toMatchObject({ FILE_STORAGE: "disk", CLAMAV_PORT: 3310 });
    expect(() => parseEnv({ ...valid, FILE_DIRECTORY: undefined })).toThrow("FILE_DIRECTORY");
    for (const folder of ["public/files", ".next/files", "src", ".", ".."]) {
      expect(() => parseEnv({ ...valid, FILE_DIRECTORY: folder })).toThrow("FILE_DIRECTORY");
    }
  });

  it("needs a bucket and region for S3, and both keys or neither (D4)", () => {
    const s3 = { ...valid, FILE_STORAGE: "s3", FILE_DIRECTORY: "" };
    expect(() => parseEnv(s3)).toThrow("S3_BUCKET");
    expect(() => parseEnv({ ...s3, S3_BUCKET: "b" })).toThrow("S3_REGION");
    const complete = { ...s3, S3_BUCKET: "b", S3_REGION: "eu-west-1" };
    expect(parseEnv(complete).FILE_STORAGE).toBe("s3");
    expect(() => parseEnv({ ...complete, S3_ACCESS_KEY_ID: "id" })).toThrow("S3_SECRET_ACCESS_KEY");
    expect(() => parseEnv({ ...complete, S3_ENDPOINT: "ftp://x" })).toThrow("S3_ENDPOINT");
    expect(() => parseEnv({ ...valid, FILE_STORAGE: "ftp" })).toThrow("FILE_STORAGE");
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
