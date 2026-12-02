import Link from "next/link";

import { ActionForm } from "@/components/action-form";
import { Field, Page, Section } from "@/components/fields";
import { TwoStepSetup } from "@/components/two-step-setup";
import { requirePageAccount } from "@/http/current-actor";

import {
  changeNameAction,
  changePasswordAction,
  endOtherSessionsAction,
  endSessionAction,
  removeTwoStepAction,
  renewRecoveryCodesAction,
} from "./actions";

const time = (value: Date) => value.toISOString().slice(0, 16).replace("T", " ");

function CurrentPassword() {
  return (
    <Field
      label="Current password"
      name="currentPassword"
      type="password"
      autoComplete="current-password"
    />
  );
}

export default async function AccountPage() {
  const { account } = await requirePageAccount();

  return (
    <Page title="My account">
      <Link href="/">Home</Link>
      <Section title="Name">
        <p>Email: {account.email}</p>
        <ActionForm action={changeNameAction} submit="Save name">
          <Field label="Name" name="name" defaultValue={account.name} maxLength={100} />
        </ActionForm>
      </Section>
      <Section title="Password">
        <ActionForm action={changePasswordAction} submit="Change password">
          <CurrentPassword />
          <Field
            label="New password (at least 12 characters)"
            name="newPassword"
            type="password"
            autoComplete="new-password"
          />
        </ActionForm>
      </Section>
      <Section title="Two-step sign-in">
        {account.hasTwoStep ? (
          <>
            <p>On. {account.unusedRecoveryCodes} recovery codes left.</p>
            <ActionForm action={renewRecoveryCodesAction} submit="Make new recovery codes">
              <CurrentPassword />
            </ActionForm>
            <ActionForm action={removeTwoStepAction} submit="Turn off two-step sign-in">
              <CurrentPassword />
            </ActionForm>
          </>
        ) : (
          <TwoStepSetup />
        )}
      </Section>
      <Section title="Sessions">
        <ul>
          {account.sessions.map((session) => (
            <li key={session.id}>
              Signed in {time(session.createdAt)}, last used {time(session.lastUsedAt)} (UTC)
              {session.current ? ", this session" : ""}
              {!session.current && (
                <ActionForm action={endSessionAction} submit="End session">
                  <input type="hidden" name="sessionId" value={session.id} />
                </ActionForm>
              )}
            </li>
          ))}
        </ul>
        <ActionForm action={endOtherSessionsAction} submit="Sign out everywhere else" />
      </Section>
    </Page>
  );
}
