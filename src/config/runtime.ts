import { getEnv } from "./env";

/** Auth.js reads its own address from NEXTAUTH_URL. It must match APP_BASE_URL. */
export function configureAuthUrl(): void {
  process.env.NEXTAUTH_URL = getEnv().APP_BASE_URL;
}

export function isSecureSite(): boolean {
  return new URL(getEnv().APP_BASE_URL).protocol === "https:";
}

/** An absolute address. Never built from a request's host header. */
export function appUrl(path: string): string {
  return new URL(path, getEnv().APP_BASE_URL).toString();
}

export type EmailSettings = {
  host: string;
  port: number;
  secure: boolean;
  user?: string;
  password?: string;
  from: string;
};

/** Undefined when email is off. */
export function getEmailSettings(): EmailSettings | undefined {
  const env = getEnv();
  if (!env.SMTP_HOST || !env.SMTP_FROM) return undefined;
  return {
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_SECURE === "true",
    user: env.SMTP_USER,
    password: env.SMTP_PASSWORD,
    from: env.SMTP_FROM,
  };
}

export function isEmailEnabled(): boolean {
  return getEmailSettings() !== undefined;
}
