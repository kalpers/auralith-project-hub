import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { Secret, TOTP } from "otpauth";

import { PRODUCT_NAME } from "@/config/product";
import { twoStepCredentials, twoStepRecoveryCodes } from "@/db/schema";
import type { Transaction } from "@/infrastructure/transactions/with-transaction";

import { createRecoveryCode, decryptForUser, encryptForUser, hashRecoveryCode } from "./secrets";

const PERIOD = 30;
const RECOVERY_CODES = 10;
const now = sql`clock_timestamp()`;

type UserRef = { id: string; organizationId: string };

function totp(secret: string, label: string): TOTP {
  return new TOTP({
    issuer: PRODUCT_NAME,
    label,
    algorithm: "SHA1",
    digits: 6,
    period: PERIOD,
    secret: Secret.fromBase32(secret),
  });
}

/** The time step a code matches, allowing one step either side, or undefined. */
export function matchTimeStep(secret: string, code: string, time: number): number | undefined {
  const digits = code.replace(/\s/g, "");
  if (!/^\d{6}$/.test(digits)) return undefined;
  const delta = totp(secret, "").validate({ token: digits, timestamp: time, window: 1 });
  return delta === null ? undefined : Math.floor(time / 1000 / PERIOD) + delta;
}

/** Starts or restarts setup. It isn't in force until confirmed. */
export async function saveUnconfirmedSecret(
  tx: Transaction,
  user: UserRef & { email: string | null },
): Promise<{ secret: string; uri: string }> {
  const secret = new Secret({ size: 20 }).base32;
  const encryptedSecret = encryptForUser(user.id, secret);
  await tx
    .insert(twoStepCredentials)
    .values({ organizationId: user.organizationId, userId: user.id, encryptedSecret })
    .onConflictDoUpdate({
      target: twoStepCredentials.userId,
      set: { encryptedSecret, lastTimeStep: null },
      setWhere: isNull(twoStepCredentials.confirmedAt),
    });
  return { secret, uri: totp(secret, user.email ?? "").toString() };
}

/** Accepts a code from the authenticator app once. The row lock makes simultaneous uses take turns. */
export async function consumeCode(
  tx: Transaction,
  userId: string,
  code: string,
  state: "confirmed" | "unconfirmed",
): Promise<boolean> {
  const [credential] = await tx
    .select()
    .from(twoStepCredentials)
    .where(
      and(
        eq(twoStepCredentials.userId, userId),
        state === "confirmed"
          ? isNotNull(twoStepCredentials.confirmedAt)
          : isNull(twoStepCredentials.confirmedAt),
      ),
    )
    .for("update");
  if (!credential) return false;

  const step = matchTimeStep(decryptForUser(userId, credential.encryptedSecret), code, Date.now());
  if (step === undefined) return false;
  if (credential.lastTimeStep !== null && step <= credential.lastTimeStep) return false;

  await tx
    .update(twoStepCredentials)
    .set({ lastTimeStep: step, ...(state === "unconfirmed" ? { confirmedAt: now } : {}) })
    .where(eq(twoStepCredentials.id, credential.id));
  return true;
}

export async function consumeRecoveryCode(
  tx: Transaction,
  userId: string,
  code: string,
): Promise<boolean> {
  const used = await tx
    .update(twoStepRecoveryCodes)
    .set({ usedAt: now })
    .where(
      and(
        eq(twoStepRecoveryCodes.userId, userId),
        eq(twoStepRecoveryCodes.codeHash, hashRecoveryCode(code)),
        isNull(twoStepRecoveryCodes.usedAt),
      ),
    )
    .returning({ id: twoStepRecoveryCodes.id });
  return used.length === 1;
}

/** Replaces all recovery codes. The plain codes are shown once. */
export async function replaceRecoveryCodes(tx: Transaction, user: UserRef): Promise<string[]> {
  const codes = Array.from({ length: RECOVERY_CODES }, createRecoveryCode);
  await tx.delete(twoStepRecoveryCodes).where(eq(twoStepRecoveryCodes.userId, user.id));
  await tx.insert(twoStepRecoveryCodes).values(
    codes.map((code) => ({
      organizationId: user.organizationId,
      userId: user.id,
      codeHash: hashRecoveryCode(code),
    })),
  );
  return codes;
}

/** Returns whether two-step sign-in was in force. */
export async function deleteTwoStep(tx: Transaction, userId: string): Promise<boolean> {
  await tx.delete(twoStepRecoveryCodes).where(eq(twoStepRecoveryCodes.userId, userId));
  const [removed] = await tx
    .delete(twoStepCredentials)
    .where(eq(twoStepCredentials.userId, userId))
    .returning({ confirmedAt: twoStepCredentials.confirmedAt });
  return Boolean(removed?.confirmedAt);
}
