import { z } from "zod";

const postgresUrl = z.url({
  protocol: /^postgres(ql)?$/,
  error: "must be a postgres:// or postgresql:// URL",
});
const httpUrl = z.url({
  protocol: /^https?$/,
  error: "must be an http:// or https:// URL",
});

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
