import type { Metadata } from "next";

import Link from "next/link";

import { ActionForm } from "@/components/action-form";
import { Avatar } from "@/components/avatar";
import { PhotoUpload } from "@/components/photo-upload";
import { AppearanceChoice } from "@/components/appearance-choice";
import { DateText } from "@/components/dates";
import { Badge, Field, LinkButton, List, Section } from "@/components/fields";
import { Page } from "@/components/signed-in-page";
import { TwoStepSetup } from "@/components/two-step-setup";
import { requirePageAccount } from "@/http/current-actor";

import {
  changeNameAction,
  changePasswordAction,
  endOtherSessionsAction,
  endSessionAction,
  removeTwoStepAction,
  removePhotoAction,
  renewRecoveryCodesAction,
  setTitleAction,
} from "./actions";

export const metadata: Metadata = { title: "My account" };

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
      <Section title="Name">
        <p className="text-sm text-muted">Email: {account.email}</p>
        <ActionForm action={changeNameAction} submit="Save name">
          <Field label="Name" name="name" defaultValue={account.name} maxLength={100} />
        </ActionForm>
      </Section>
      <Section title="Profile">
        <p className="mb-3 flex items-center gap-3 text-sm text-muted">
          <Avatar name={account.name} size={48} photo={account.photo} />
          <span>
            Everyone signed in can see your name, title and photo.{" "}
            <Link href={`/people/${account.id}`} className="text-link">
              View your profile
            </Link>
          </span>
        </p>
        <ActionForm action={setTitleAction} submit="Save title">
          <Field label="Title (optional)" name="title" defaultValue={account.title ?? ""} maxLength={100} />
        </ActionForm>
        <PhotoUpload hasPhoto={Boolean(account.photo)} />
        {account.photo && (
          <ActionForm action={removePhotoAction} submit="Remove photo" />
        )}
      </Section>
      <Section title="Appearance">
        <p className="mb-3 text-sm text-muted">
          Light or dark, or the same as your device. Kept for you wherever you sign in.
        </p>
        <AppearanceChoice current={account.appearance} inline />
      </Section>
      <Section title="Notifications">
        <p className="text-sm">
          Choose which notifications are also emailed to you, and whether you watch items automatically.
        </p>
        <p className="mt-3">
          <LinkButton href="/account/notifications">Notification settings</LinkButton>
        </p>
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
            <p>
              <Badge kind="success">On</Badge> {account.unusedRecoveryCodes} recovery codes left.
            </p>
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
        <List label="Sessions">
          {account.sessions.map((session) => (
            <li
              key={session.id}
              className="flex flex-wrap items-center justify-between gap-x-4 px-4 py-2 text-sm"
            >
              <span>
                Signed in <DateText value={session.createdAt} time />, last used{" "}
                <DateText value={session.lastUsedAt} time />
                {session.current && (
                  <>
                    {" "}
                    <Badge kind="accent">This session</Badge>
                  </>
                )}
              </span>
              {!session.current && (
                <ActionForm action={endSessionAction} submit="End session">
                  <input type="hidden" name="sessionId" value={session.id} />
                </ActionForm>
              )}
            </li>
          ))}
        </List>
        <ActionForm action={endOtherSessionsAction} submit="Sign out everywhere else" />
      </Section>
    </Page>
  );
}
