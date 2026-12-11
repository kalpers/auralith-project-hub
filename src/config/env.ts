import path from "node:path";

import { z } from "zod";

const postgresUrl = z.url({
  protocol: /^postgres(ql)?$/,
  error: "must be a postgres:// or postgresql:// URL",
});
const httpUrl = z.url({
  protocol: /^https?$/,
  error: "must be an http:// or https:// URL",
});

const optionalText = z.preprocess((value) => (value === "" ? undefined : value), z.string().optional());

/** Files are never where Next.js serves from, nor the whole project, which holds those folders (D3). */
function isServedFolder(directory: string): boolean {
  const project = process.cwd();
  const target = path.resolve(/*turbopackIgnore: true*/ project, directory);
  const inside = (folder: string, holder: string) => {
    const relative = path.relative(holder, folder);
    return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
  };
  return (
    inside(project, target) ||
    ["public", ".next", "src"].some((name) =>
      inside(target, path.join(/*turbopackIgnore: true*/ project, name)),
    )
  );
}

export function isLoopbackUrl(value: string): boolean {
  return ["localhost", "127.0.0.1", "[::1]"].includes(new URL(value).hostname);
}

const envSchema = z.object({
  NODE_ENV: z
    .enum(["development", "test", "production"], {
      error: "must be one of development, test, production",
    })
    .default("development"),
  // The runtime role (Phase 1 D5): no DDL, and audit rows can only be read and added.
  DATABASE_URL: postgresUrl,
  // The schema owner, for migrations and db:roles only. Optional, as the web process never uses it.
  MIGRATION_DATABASE_URL: z.preprocess((value) => (value === "" ? undefined : value), postgresUrl.optional()),
  // Only test tooling reads these.
  TEST_DATABASE_URL: postgresUrl.optional(),
  TEST_MIGRATION_DATABASE_URL: postgresUrl.optional(),
  APP_BASE_URL: httpUrl,
  // Session and two-step keys are derived from this (Phase 2 D13).
  APP_SECRET: z
    .string({ error: "must be set" })
    .regex(/^[A-Za-z0-9+/_-]+={0,2}$/, { error: "must be base64" })
    .refine((value) => Buffer.from(value, "base64").length >= 32, {
      error: "must hold at least 32 bytes",
    }),
  // Email is off when SMTP_HOST is empty (D14).
  SMTP_HOST: optionalText,
  SMTP_PORT: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.coerce.number().int().min(1).max(65535).default(587),
  ),
  // True for TLS from the start (usually port 465). Otherwise STARTTLS is required.
  SMTP_SECURE: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.enum(["true", "false"]).default("false"),
  ),
  SMTP_USER: optionalText,
  SMTP_PASSWORD: optionalText,
  SMTP_FROM: optionalText,
  // Where uploaded files are kept (Phase 11 D1 to D4). Never in PostgreSQL or `public/`.
  FILE_STORAGE: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.enum(["disk", "s3"], { error: "must be disk or s3" }).default("disk"),
  ),
  FILE_DIRECTORY: optionalText,
  S3_BUCKET: optionalText,
  S3_REGION: optionalText,
  S3_ENDPOINT: z.preprocess((value) => (value === "" ? undefined : value), httpUrl.optional()),
  S3_ACCESS_KEY_ID: optionalText,
  S3_SECRET_ACCESS_KEY: optionalText,
  // Uploads aren't scanned for viruses when CLAMAV_HOST is empty (D10).
  CLAMAV_HOST: optionalText,
  CLAMAV_PORT: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.coerce.number().int().min(1).max(65535).default(3310),
  ),
  // How many proxies in front of the web process add to X-Forwarded-For (Phase 20 D15).
  TRUSTED_PROXY_HOPS: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.coerce
      .number({ error: "must be a whole number from 0 to 5" })
      .int({ error: "must be a whole number from 0 to 5" })
      .min(0, { error: "must be a whole number from 0 to 5" })
      .max(5, { error: "must be a whole number from 0 to 5" })
      .default(0),
  ),
  // Only browser tests turn limits off, and only on loopback (Phase 20 D16).
  RATE_LIMITS: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.enum(["on", "off"], { error: "must be on or off" }).default("on"),
  ),
  // Where pg_dump and pg_restore are, if not on PATH (Phase 20 D24, C5).
  POSTGRES_BIN_DIR: optionalText,
  // The GitHub integration is off when GITHUB_APP_ID is empty (Phase 23 D3). The three secrets are
  // set together. The private key is read from a file, never from the environment itself.
  GITHUB_APP_ID: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.string().regex(/^\d{1,12}$/, { error: "must be the App's numeric ID" }).optional(),
  ),
  GITHUB_APP_PRIVATE_KEY_FILE: optionalText,
  GITHUB_WEBHOOK_SECRET: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.string().min(20, { error: "must be at least 20 characters" }).optional(),
  ),
  // GitHub Enterprise Server sets both, such as https://github.example.com/api/v3 and https://github.example.com.
  GITHUB_API_URL: z.preprocess(
    (value) => (value === "" ? undefined : value),
    httpUrl.default("https://api.github.com"),
  ),
  GITHUB_WEB_URL: z.preprocess(
    (value) => (value === "" ? undefined : value),
    httpUrl.default("https://github.com"),
  ),
  // Only tests read this: a local S3 gateway (D5).
  TEST_S3_ENDPOINT: z.preprocess(
    (value) => (value === "" ? undefined : value),
    httpUrl.default("http://127.0.0.1:7072"),
  ),
}).superRefine((value, context) => {
  const needed = (name: string, message: string) =>
    context.addIssue({ code: "custom", path: [name], message });
  if (value.FILE_STORAGE === "disk") {
    if (!value.FILE_DIRECTORY) needed("FILE_DIRECTORY", "must be set when FILE_STORAGE is disk");
    else if (isServedFolder(value.FILE_DIRECTORY)) {
      needed("FILE_DIRECTORY", "must not be in a folder that is served or rebuilt");
    }
  } else {
    if (!value.S3_BUCKET) needed("S3_BUCKET", "must be set when FILE_STORAGE is s3");
    if (!value.S3_REGION) needed("S3_REGION", "must be set when FILE_STORAGE is s3");
  }
  if (Boolean(value.S3_ACCESS_KEY_ID) !== Boolean(value.S3_SECRET_ACCESS_KEY)) {
    needed("S3_SECRET_ACCESS_KEY", "must be set exactly when S3_ACCESS_KEY_ID is");
  }
  if (value.RATE_LIMITS === "off" && !isLoopbackUrl(value.APP_BASE_URL)) {
    needed("RATE_LIMITS", "may be off only when APP_BASE_URL is on loopback");
  }
  const github = [value.GITHUB_APP_ID, value.GITHUB_APP_PRIVATE_KEY_FILE, value.GITHUB_WEBHOOK_SECRET];
  if (github.some(Boolean) && !github.every(Boolean)) {
    for (const [name, set] of [
      ["GITHUB_APP_ID", value.GITHUB_APP_ID],
      ["GITHUB_APP_PRIVATE_KEY_FILE", value.GITHUB_APP_PRIVATE_KEY_FILE],
      ["GITHUB_WEBHOOK_SECRET", value.GITHUB_WEBHOOK_SECRET],
    ] as const) {
      if (!set) needed(name, "must be set with the other GitHub settings");
    }
  }
  if (value.SMTP_HOST && !value.SMTP_FROM) {
    context.addIssue({ code: "custom", path: ["SMTP_FROM"], message: "must be set with SMTP_HOST" });
  }
  if (Boolean(value.SMTP_USER) !== Boolean(value.SMTP_PASSWORD)) {
    context.addIssue({
      code: "custom",
      path: ["SMTP_PASSWORD"],
      message: "must be set exactly when SMTP_USER is",
    });
  }
});

export type Env = z.infer<typeof envSchema>;

/** Holds the names of the invalid variables, which are safe to log, never their values. */
export class ConfigurationError extends Error {
  constructor(
    message: string,
    readonly variables: string[],
  ) {
    super(message);
    this.name = "ConfigurationError";
  }
}

/** Validates configuration. Error messages name variables, never their values. */
export function parseEnv(source: Record<string, string | undefined>): Env {
  const result = envSchema.safeParse(source);

  if (!result.success) {
    const problems = result.error.issues.map(
      (issue) => `  ${issue.path.join(".")}: ${issue.message}`,
    );
    throw new ConfigurationError(
      `Invalid environment configuration:\n${problems.join("\n")}`,
      result.error.issues.map((issue) => issue.path.join(".")),
    );
  }

  return result.data;
}

let cached: Env | undefined;

export function getEnv(): Env {
  cached ??= parseEnv(process.env);
  return cached;
}
