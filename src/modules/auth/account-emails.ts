import { eq } from "drizzle-orm";

import { appUrl } from "@/config/runtime";
import { PRODUCT_NAME } from "@/config/product";
import type { Database } from "@/db";
import { organizations, users } from "@/db/schema";
import type { Mailer } from "@/infrastructure/email/mailer";
import type { OutboxHandlers } from "@/infrastructure/outbox/dispatch-outbox";
import { withTransaction } from "@/infrastructure/transactions/with-transaction";

import { accountEventDefinitions, type NoticeKind } from "./account-events";
import { createLink, type LinkPurpose } from "./account-links";

const NOTICE_TEXT: Record<NoticeKind, string> = {
  reset_link_created:
    "An administrator made a password reset link for your account. Whoever has the link can set a new password and sign in as you. If you didn't ask for this, speak to your administrators.",
  two_step_removed:
    "Two-step sign-in was removed from your account. If you didn't ask for this, speak to your administrators.",
  email_changed:
    "An administrator changed the email address on your account. If you didn't ask for this, speak to your administrators.",
  password_reset:
    "Your password was reset with a link, and you were signed out everywhere. If this wasn't you, speak to your administrators.",
  admin_self_granted:
    "An organization administrator gave themselves access to an SBU or group that can open projects in your SBU. The audit log shows who.",
  item_restriction_removed:
    "A project administrator removed the restriction from a work item you reported. Everyone who can browse its project can now see it.",
  item_access_requested:
    "Someone asked for access to a work item you can answer for. Open the project's Requests, or the item, to answer.",
};

/** Notices about work items, rather than the account itself (Phase 5 C5). */
const ITEM_NOTICES: readonly NoticeKind[] = ["item_restriction_removed", "item_access_requested"];

export function noticeText(kind: NoticeKind): string {
  return NOTICE_TEXT[kind];
}

/** Email for account events. The user's state is checked again at delivery. */
export function createAccountEmailHandlers(database: Database, send: Mailer): OutboxHandlers {
  async function loadUser(payload: Record<string, unknown>) {
    const [row] = await database
      .select({ user: users, organizationName: organizations.name })
      .from(users)
      .innerJoin(organizations, eq(organizations.id, users.organizationId))
      .where(eq(users.id, String(payload.userId)));
    return row;
  }

  function linkHandler(
    purpose: LinkPurpose,
    write: (organizationName: string, url: string) => { subject: string; text: string },
  ): OutboxHandlers[string] {
    return async ({ payload, signal }) => {
      const link = await withTransaction(database, async (tx) => {
        const [user] = await tx
          .select()
          .from(users)
          .where(eq(users.id, String(payload.userId)))
          .for("no key update");
        if (user?.status !== (purpose === "invitation" ? "invited" : "active")) return undefined;
        return {
          email: user.email,
          path: await createLink(tx, {
            user,
            purpose,
            delivery: "email",
            actor: { type: "system" },
          }),
        };
      });
      const row = await loadUser(payload);
      if (!link?.email || !row) return;
      await send({ to: link.email, ...write(row.organizationName, appUrl(link.path)) }, signal);
    };
  }

  return {
    "account.invitation-requested": linkHandler("invitation", (organizationName, url) => ({
      subject: `You're invited to ${PRODUCT_NAME}`,
      text: `You've been invited to join ${organizationName} on ${PRODUCT_NAME}.\n\nChoose a password here within 7 days:\n${url}\n`,
    })),
    "account.reset-requested": linkHandler("reset", (_organizationName, url) => ({
      subject: `Reset your ${PRODUCT_NAME} password`,
      text: `Choose a new password here within 1 hour:\n${url}\n\nIf you didn't ask for this, you can ignore it.\n`,
    })),
    "account.notice-created": async ({ payload, signal }) => {
      const row = await loadUser(payload);
      if (row?.user.status !== "active" || !row.user.email) return;
      const { kind } = accountEventDefinitions["account.notice-created"].parse(payload);
      await send(
        {
          to: row.user.email,
          subject: ITEM_NOTICES.includes(kind)
            ? `Work item access in ${PRODUCT_NAME}`
            : `A change to your ${PRODUCT_NAME} account`,
          text: `${noticeText(kind)}\n`,
        },
        signal,
      );
    },
    "account.test-email-requested": async ({ payload, signal }) => {
      const row = await loadUser(payload);
      if (row?.user.status !== "active" || !row.user.email) return;
      await send(
        {
          to: row.user.email,
          subject: `${PRODUCT_NAME} test email`,
          text: `Email from ${PRODUCT_NAME} is working.\n`,
        },
        signal,
      );
    },
  };
}
