import Link from "next/link";

import { sendTestEmailAction, updateSettingsAction } from "@/app/admin/actions";
import { ActionForm } from "@/components/action-form";
import { Field, Page, Section } from "@/components/fields";
import { isEmailEnabled } from "@/config/runtime";
import { requirePageAccount } from "@/http/current-actor";
import { loadSettingsPage } from "@/http/page-data";

export default async function SettingsPage() {
  const { actor } = await requirePageAccount();
  const settings = await loadSettingsPage(actor);

  return (
    <Page title="Organization settings">
      <Link href="/">Home</Link>
      <ActionForm action={updateSettingsAction} submit="Save">
        <input type="hidden" name="version" value={settings.version} />
        <Field label="Name" name="name" defaultValue={settings.name} maxLength={100} />
        <label>
          <input
            key={String(settings.requireTwoStep)}
            type="checkbox"
            name="requireTwoStep"
            defaultChecked={settings.requireTwoStep}
          />{" "}
          Require two-step sign-in for everyone
        </label>
        <p>{settings.peopleWithoutTwoStep} active users don&apos;t have it set up.</p>
      </ActionForm>
      <Section title="Email">
        {isEmailEnabled() ? (
          <ActionForm action={sendTestEmailAction} submit="Send me a test email" />
        ) : (
          <p>Email is off. Invitations and resets use links you hand over.</p>
        )}
      </Section>
    </Page>
  );
}
