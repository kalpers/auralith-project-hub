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
}).superRefine((value, context) => {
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
