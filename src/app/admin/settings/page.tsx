import type { Metadata } from "next";

import { sendTestEmailAction, updateSettingsAction } from "@/app/admin/actions";
import { ActionForm } from "@/components/action-form";
import { Checkbox, Field, Notice, Section } from "@/components/fields";
import { Page } from "@/components/signed-in-page";
import { isEmailEnabled } from "@/config/runtime";
import { requirePageAccount } from "@/http/current-actor";
import { loadSettingsPage } from "@/http/page-data";

export const metadata: Metadata = { title: "Organization settings" };

export default async function SettingsPage() {
  const { actor } = await requirePageAccount();
  const settings = await loadSettingsPage(actor);

  return (
    <Page title="Organization settings" sidebar="admin">
      <ActionForm action={updateSettingsAction} submit="Save">
        <input type="hidden" name="version" value={settings.version} />
        <Field label="Name" name="name" defaultValue={settings.name} maxLength={100} />
        <Checkbox
          key={String(settings.requireTwoStep)}
          name="requireTwoStep"
          defaultChecked={settings.requireTwoStep}
          label="Require two-step sign-in for everyone"
        />
        <p className="text-sm text-muted">
          {settings.peopleWithoutTwoStep} active users don&apos;t have it set up.
        </p>
      </ActionForm>
      <Section title="Email">
        {isEmailEnabled() ? (
          <ActionForm action={sendTestEmailAction} submit="Send me a test email" />
        ) : (
          <Notice kind="info">Email is off. Invitations and resets use links you hand over.</Notice>
        )}
      </Section>
    </Page>
  );
}
