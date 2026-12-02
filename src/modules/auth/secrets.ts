import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
} from "node:crypto";

import { getEnv } from "@/config/env";

/** Derives a separate key for each use from APP_SECRET. */
export function deriveKey(use: "session" | "two-step" | "recovery-code"): Buffer {
  const secret = Buffer.from(getEnv().APP_SECRET, "base64");
  return Buffer.from(hkdfSync("sha256", secret, "", `auralith_projects:${use}`, 32));
}

/** A random 256-bit token. Only its hash is stored. */
export function createToken(): { token: string; tokenHash: string } {
  const token = randomBytes(32).toString("base64url");
  return { token, tokenHash: hashToken(token) };
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** Bound to the user, so a stored value can't be moved to another account. */
export function encryptForUser(userId: string, plain: string): string {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", deriveKey("two-step"), nonce);
  cipher.setAAD(Buffer.from(userId));
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return ["v1", nonce, cipher.getAuthTag(), data]
    .map((part) => (typeof part === "string" ? part : part.toString("base64url")))
    .join(".");
}

export function decryptForUser(userId: string, stored: string): string {
  const [version, nonce, tag, data] = stored.split(".");
  if (version !== "v1" || !nonce || !tag || !data) throw new Error("Unreadable secret");
  const decipher = createDecipheriv(
    "aes-256-gcm",
    deriveKey("two-step"),
    Buffer.from(nonce, "base64url"),
    { authTagLength: 16 },
  );
  decipher.setAAD(Buffer.from(userId));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(data, "base64url")), decipher.final()]).toString(
    "utf8",
  );
}

const CODE_ALPHABET = "abcdefghijkmnpqrstuvwxyz23456789"; // 32 characters, none easily confused

/** 80 random bits, as four groups of four. */
export function createRecoveryCode(): string {
  const characters = [...randomBytes(16)].map((byte) => CODE_ALPHABET[byte % 32]);
  return [0, 4, 8, 12].map((start) => characters.slice(start, start + 4).join("")).join("-");
}

export function hashRecoveryCode(code: string): string {
  const normal = code.toLowerCase().replace(/[\s-]/g, "");
  return createHmac("sha256", deriveKey("recovery-code")).update(normal).digest("hex");
}
