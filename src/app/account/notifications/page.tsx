import type { Metadata } from "next";
import Link from "next/link";

import { savePreferencesAction } from "@/app/notifications/actions";
import { ActionForm } from "@/components/action-form";
import { Checkbox, Notice } from "@/components/fields";
import { Page } from "@/components/signed-in-page";
import { isEmailEnabled } from "@/config/runtime";
import { requirePageAccount } from "@/http/current-actor";
import { loadNotificationChoicesPage } from "@/http/page-data";
import { EMAIL_CHOICE_LABELS, EMAIL_CHOICES } from "@/modules/notifications/notification-kinds";

export const metadata: Metadata = { title: "Notification settings" };

/** A person's own choices (11.1, 11.3, Phase 13 D2, D20). In-app notices can't be turned off. */
export default async function NotificationChoicesPage() {
  const { actor } = await requirePageAccount();
  const choices = await loadNotificationChoicesPage(actor);

  return (
    <Page
      title="Notification settings"
      before={
        <p className="mb-2 text-sm">
          <Link href="/notifications" className="text-link">
            Notifications
          </Link>
        </p>
      }
    >
      <p className="mb-4 text-sm">
        You always see notifications in the app. Email is extra, for the events you choose below.
      </p>
      {!isEmailEnabled() && (
        <Notice kind="info">Email is off for now. Your choices apply once an administrator turns it on.</Notice>
      )}
      <ActionForm action={savePreferencesAction} submit="Save">
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-2 font-semibold">Watching</legend>
          <Checkbox
            name="autoWatch"
            defaultChecked={choices.autoWatch}
            label="Watch items I report, am assigned or comment on"
          />
          <p className="text-sm text-muted">
            Watchers hear of comments, status changes and field changes. Turning this off keeps what you already watch.
          </p>
        </fieldset>
        <fieldset className="mt-4 flex flex-col gap-2">
          <legend className="mb-2 font-semibold">Email me when</legend>
          {EMAIL_CHOICES.map((choice) => (
            <Checkbox
              key={choice}
              name={`email-${choice}`}
              defaultChecked={choices.email[choice]}
              label={EMAIL_CHOICE_LABELS[choice]}
            />
          ))}
        </fieldset>
      </ActionForm>
    </Page>
  );
}
