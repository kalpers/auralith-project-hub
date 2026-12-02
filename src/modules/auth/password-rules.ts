import { PRODUCT_NAME, PRODUCT_SHORT_NAME } from "@/config/product";
import { AppError } from "@/infrastructure/errors/app-error";

import commonPasswords from "./data/common-passwords.json";

const common = new Set<string>(commonPasswords);

export const PASSWORD_REFUSALS = {
  too_short: "Use at least 12 characters.",
  too_long: "Use at most 128 characters.",
  common: "This password is too common. Choose another.",
  personal: "Don't use your name, your email address or the product name as your password.",
} as const;

export type PasswordRefusal = keyof typeof PASSWORD_REFUSALS;

export class PasswordRefusedError extends AppError {
  constructor(readonly reason: PasswordRefusal) {
    super("validation_failed");
  }
}

const squash = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/** The reason a password is refused, if any. */
export function checkPassword(
  password: string,
  user: { email: string | null; name: string },
): PasswordRefusal | undefined {
  const normal = password.normalize("NFC");
  if ([...normal].length < 12) return "too_short";
  if ([...normal].length > 128) return "too_long";
  if (common.has(normal.toLowerCase())) return "common";

  // Refuses a password that is one of these, alone or with only digits added.
  const bare = squash(normal).replace(/^\d+|\d+$/g, "");
  const personal = [user.email, user.email?.split("@")[0], user.name, PRODUCT_NAME, PRODUCT_SHORT_NAME]
    .map((value) => squash(value ?? "").replace(/^\d+|\d+$/g, ""))
    .filter((value) => value.length > 0);
  if (personal.includes(bare)) return "personal";
  return undefined;
}

export function assertPasswordAllowed(
  password: string,
  user: { email: string | null; name: string },
): void {
  const reason = checkPassword(password, user);
  if (reason) throw new PasswordRefusedError(reason);
}
