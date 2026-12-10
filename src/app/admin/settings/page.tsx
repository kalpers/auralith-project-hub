import type { Metadata } from "next";

import { sendTestEmailAction, updateSettingsAction } from "@/app/admin/actions";
import { ActionForm } from "@/components/action-form";
import { Checkbox, Field, Notice, Section, Select } from "@/components/fields";
import { Page } from "@/components/signed-in-page";
import { isEmailEnabled, isScanningEnabled } from "@/config/runtime";
import { MAX_UPLOAD_MEGABYTES, MIN_UPLOAD_MEGABYTES } from "@/modules/files/file-rules";
import { timeZones } from "@/modules/notifications/notification-rules";
import { SEARCH_LANGUAGE_LABELS, SEARCH_LANGUAGES } from "@/modules/search/search-rules";
import { requirePageAccount } from "@/http/current-actor";
import { loadSettingsPage } from "@/http/page-data";
import { retentionRows } from "@/modules/organization/retention";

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
        <Field
          label="Largest file people can attach (MB)"
          name="maxUploadMegabytes"
          type="number"
          inputMode="numeric"
          min={MIN_UPLOAD_MEGABYTES}
          max={MAX_UPLOAD_MEGABYTES}
          step={1}
          required
          defaultValue={settings.maxUploadMegabytes}
          hint={`From ${MIN_UPLOAD_MEGABYTES} to ${MAX_UPLOAD_MEGABYTES} MB.`}
        />
        <Select label="Time zone" name="timeZone" defaultValue={settings.timeZone} aria-describedby="time-zone-hint">
          {timeZones().map((zone) => (
            <option key={zone} value={zone}>
              {zone.replaceAll("_", " ")}
            </option>
          ))}
        </Select>
        <p id="time-zone-hint" className="text-sm text-muted">
          Due date reminders go out from 08:00 the day before, in this time zone.
        </p>
        <Select
          label="Search language"
          name="searchLanguage"
          defaultValue={settings.searchLanguage}
          aria-describedby="search-language-hint"
        >
          {SEARCH_LANGUAGES.map((language) => (
            <option key={language} value={language}>
              {SEARCH_LANGUAGE_LABELS[language]}
            </option>
          ))}
        </Select>
        <p id="search-language-hint" className="text-sm text-muted">
          After a change, search rebuilds its index in the background. Until it finishes, some words may not be found.
        </p>
      </ActionForm>
      <Section title="Data kept">
        <table className="w-full text-left text-sm">
          <caption className="sr-only">How long each kind of data is kept</caption>
          <thead>
            <tr>
              <th scope="col" className="py-1 pr-3">Data</th>
              <th scope="col" className="py-1">Kept</th>
            </tr>
          </thead>
          <tbody>
            {retentionRows().map((row) => (
              <tr key={row.what} className="border-t border-line align-top">
                <th scope="row" className="py-2 pr-3 font-normal">{row.what}</th>
                <td className="py-2">{row.kept}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>
      <Section title="Files">
        {isScanningEnabled() ? (
          <Notice kind="info">
            Uploads are scanned for viruses. While the scanner can&apos;t be reached, uploads are refused.
          </Notice>
        ) : (
          <Notice kind="warning">
            Virus scanning is off. Set CLAMAV_HOST in the server&apos;s configuration to scan every upload.
          </Notice>
        )}
      </Section>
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
