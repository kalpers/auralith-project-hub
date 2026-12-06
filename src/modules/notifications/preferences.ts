import { eq } from "drizzle-orm";
import { z } from "zod";

import type { Database } from "@/db";
import { notificationPreferences } from "@/db/schema";
import { AppError } from "@/infrastructure/errors/app-error";
import { withTransaction, type Transaction } from "@/infrastructure/transactions/with-transaction";
import { requireUser, type Actor } from "@/modules/permissions/authorize";

import { DEFAULT_EMAIL, EMAIL_CHOICES, type EmailChoice } from "./notification-kinds";

/** A person's choices (11.1, 11.3, D2, D20). In-app notices can't be turned off. */
export type Preferences = { autoWatch: boolean; email: Record<EmailChoice, boolean> };

const COLUMNS = {
  assigned: "emailAssigned",
  mentioned: "emailMentioned",
  commented: "emailCommented",
  status: "emailStatus",
  fields: "emailFields",
  due: "emailDue",
  sprints: "emailSprints",
  accessRequests: "emailAccessRequests",
  restrictionRemoved: "emailRestrictionRemoved",
} as const satisfies Record<EmailChoice, keyof typeof notificationPreferences.$inferSelect>;

export const preferencesSchema = z.strictObject({
  autoWatch: z.boolean(),
  email: z.strictObject(
    Object.fromEntries(EMAIL_CHOICES.map((choice) => [choice, z.boolean()])) as Record<EmailChoice, z.ZodBoolean>,
  ),
});

/** What a person chose, or the defaults. */
export async function loadPreferences(tx: Transaction, userId: string): Promise<Preferences> {
  const [row] = await tx
    .select()
    .from(notificationPreferences)
    .where(eq(notificationPreferences.userId, userId));
  if (!row) return { autoWatch: true, email: { ...DEFAULT_EMAIL } };
  return {
    autoWatch: row.autoWatch,
    email: Object.fromEntries(EMAIL_CHOICES.map((choice) => [choice, row[COLUMNS[choice]]])) as Record<
      EmailChoice,
      boolean
    >,
  };
}

export async function getMyPreferences(database: Database, actor: Actor | null): Promise<Preferences> {
  return withTransaction(database, async (tx) => {
    const user = await requireUser(tx, actor);
    return loadPreferences(tx, user.id);
  });
}

/** Not audited (D26): a personal choice. */
export async function setMyPreferences(
  database: Database,
  actor: Actor | null,
  input: Preferences,
): Promise<void> {
  await withTransaction(database, async (tx) => {
    const user = await requireUser(tx, actor, { lock: true });
    // After the session check, so a caller without one learns nothing about the shape.
    const parsed = preferencesSchema.safeParse(input);
    if (!parsed.success) throw new AppError("validation_failed", { cause: parsed.error });
    const choices = parsed.data;
    const values = {
      autoWatch: choices.autoWatch,
      ...Object.fromEntries(EMAIL_CHOICES.map((choice) => [COLUMNS[choice], choices.email[choice]])),
    };
    await tx
      .insert(notificationPreferences)
      .values({ organizationId: user.organizationId, userId: user.id, ...values })
      .onConflictDoUpdate({ target: notificationPreferences.userId, set: values });
  });
}
