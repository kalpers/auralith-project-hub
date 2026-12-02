import { z } from "zod";

import { accountNotices } from "@/db/schema";
import { writeOutboxEvent } from "@/infrastructure/outbox/write-outbox-event";
import type { Transaction } from "@/infrastructure/transactions/with-transaction";

export const NOTICE_KINDS = [
  "reset_link_created",
  "two_step_removed",
  "email_changed",
  "password_reset",
  "admin_self_granted",
] as const;
export type NoticeKind = (typeof NOTICE_KINDS)[number];

const userId = z.uuid();

/** Links are made at delivery, so no token is ever in the outbox. */
export const accountEventDefinitions = {
  "account.invitation-requested": z.strictObject({ userId }),
  "account.reset-requested": z.strictObject({ userId }),
  "account.notice-created": z.strictObject({ userId, kind: z.enum(NOTICE_KINDS) }),
  "account.test-email-requested": z.strictObject({ userId }),
};

type Target = { id: string; organizationId: string };

export async function requestEmail(
  tx: Transaction,
  event: "account.invitation-requested" | "account.reset-requested" | "account.test-email-requested",
  user: Target,
): Promise<void> {
  await writeOutboxEvent(tx, accountEventDefinitions, {
    organizationId: user.organizationId,
    event,
    payload: { userId: user.id },
  });
}

/** Tells a user about a security change, in the app and by email when it is on. */
export async function createNotice(
  tx: Transaction,
  user: Target,
  kind: NoticeKind,
  emailEnabled: boolean,
): Promise<void> {
  await tx
    .insert(accountNotices)
    .values({ organizationId: user.organizationId, userId: user.id, kind });
  if (!emailEnabled) return;
  await writeOutboxEvent(tx, accountEventDefinitions, {
    organizationId: user.organizationId,
    event: "account.notice-created",
    payload: { userId: user.id, kind },
  });
}
