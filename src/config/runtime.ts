import { createPrivateKey } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import { ConfigurationError, getEnv, isLoopbackUrl } from "./env";

/** Auth.js reads its own address from NEXTAUTH_URL. It must match APP_BASE_URL. */
export function configureAuthUrl(): void {
  process.env.NEXTAUTH_URL = getEnv().APP_BASE_URL;
}

/** How many proxies in front of the web process to trust for the client's address (Phase 20 D15). */
export function trustedProxyHops(): number {
  return getEnv().TRUSTED_PROXY_HOPS;
}

/** Off only for browser tests on loopback (Phase 20 D16). */
export function areRateLimitsOn(): boolean {
  return getEnv().RATE_LIMITS === "on";
}

/** True when the site is reached somewhere other than this machine and no proxy is trusted. */
export function clientAddressMayBeForged(): boolean {
  const env = getEnv();
  return env.TRUSTED_PROXY_HOPS === 0 && !isLoopbackUrl(env.APP_BASE_URL);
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

export type FileStorageSettings =
  | { type: "disk"; directory: string }
  | {
      type: "s3";
      bucket: string;
      region: string;
      endpoint?: string;
      credentials?: { accessKeyId: string; secretAccessKey: string };
    };

/** Where uploaded files are kept (Phase 11 D1 to D4). Without keys, S3 uses the machine's role. */
export function getFileStorageSettings(): FileStorageSettings {
  const env = getEnv();
  if (env.FILE_STORAGE === "disk") {
    return { type: "disk", directory: path.resolve(/*turbopackIgnore: true*/ env.FILE_DIRECTORY!) };
  }
  return {
    type: "s3",
    bucket: env.S3_BUCKET!,
    region: env.S3_REGION!,
    endpoint: env.S3_ENDPOINT,
    credentials:
      env.S3_ACCESS_KEY_ID && env.S3_SECRET_ACCESS_KEY
        ? { accessKeyId: env.S3_ACCESS_KEY_ID, secretAccessKey: env.S3_SECRET_ACCESS_KEY }
        : undefined,
  };
}

/** Undefined when uploads aren't scanned (D10). */
export function getScannerSettings(): { host: string; port: number } | undefined {
  const { CLAMAV_HOST: host, CLAMAV_PORT: port } = getEnv();
  return host ? { host, port } : undefined;
}

export function isScanningEnabled(): boolean {
  return getScannerSettings() !== undefined;
}

/** Tests only: the local S3 gateway (D5). */
export function getTestS3Endpoint(): string {
  return getEnv().TEST_S3_ENDPOINT;
}

export type GitHubSettings = {
  appId: string;
  /** PEM text, read once from GITHUB_APP_PRIVATE_KEY_FILE. Never logged. */
  privateKey: string;
  webhookSecret: string;
  /** Without a trailing slash, such as https://api.github.com. */
  apiUrl: string;
  /** Where GitHub's own pages are. Only links under it are shown (Phase 23 D12). */
  webUrl: string;
};

let githubKey: { file: string; pem: string } | undefined;

/**
 * Undefined when the GitHub integration is off (Phase 23 D3). The key file is read here, the only
 * place settings are read, and a missing or unreadable one names the variable, never the file's text.
 */
export function getGitHubSettings(): GitHubSettings | undefined {
  const env = getEnv();
  if (!env.GITHUB_APP_ID || !env.GITHUB_APP_PRIVATE_KEY_FILE || !env.GITHUB_WEBHOOK_SECRET) return undefined;
  const file = path.resolve(/*turbopackIgnore: true*/ env.GITHUB_APP_PRIVATE_KEY_FILE);
  if (githubKey?.file !== file) {
    let pem: string;
    try {
      pem = readFileSync(file, "utf8");
      createPrivateKey(pem);
    } catch {
      throw new ConfigurationError(
        "GITHUB_APP_PRIVATE_KEY_FILE must name a readable PEM private key",
        ["GITHUB_APP_PRIVATE_KEY_FILE"],
      );
    }
    githubKey = { file, pem };
  }
  return {
    appId: env.GITHUB_APP_ID,
    privateKey: githubKey.pem,
    webhookSecret: env.GITHUB_WEBHOOK_SECRET,
    apiUrl: env.GITHUB_API_URL.replace(/\/+$/, ""),
    webUrl: env.GITHUB_WEB_URL.replace(/\/+$/, ""),
  };
}

/** Whether the GitHub integration is on, without reading the key. */
export function isGitHubEnabled(): boolean {
  const env = getEnv();
  return Boolean(env.GITHUB_APP_ID && env.GITHUB_APP_PRIVATE_KEY_FILE && env.GITHUB_WEBHOOK_SECRET);
}

/** GitHub's web address, for checking stored links even while the integration is off. */
export function gitHubWebUrl(): string {
  return getEnv().GITHUB_WEB_URL.replace(/\/+$/, "");
}
