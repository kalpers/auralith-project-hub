import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";

import {
  addAdminAction,
  anonymizeUserAction,
  createResetLinkAction,
  deactivateUserAction,
  reactivateUserAction,
  removeAdminAction,
  removeUserTwoStepAction,
  renewInvitationAction,
  unlockUserAction,
  updateUserAction,
} from "@/app/admin/actions";
import { ActionForm } from "@/components/action-form";
import { DeliveryChoice } from "@/components/delivery-choice";
import { Field, Page, Section } from "@/components/fields";
import { isEmailEnabled } from "@/config/runtime";
import type { FormAction } from "@/http/action-state";
import { requirePageAccount } from "@/http/current-actor";
import { loadUserPage } from "@/http/page-data";

export default async function UserPage({ params }: { params: Promise<{ userId: string }> }) {
  const { actor, account } = await requirePageAccount();
  const { userId } = await params;
  if (!z.uuid().safeParse(userId).success) notFound();
  const user = await loadUserPage(actor, userId);

  const can = new Set<string>(account.permissions);
  const id = <input type="hidden" name="userId" value={user.id} />;
  const button = (action: FormAction, submit: string) => (
    <ActionForm action={action} submit={submit}>
      {id}
    </ActionForm>
  );

  return (
    <Page title={user.name}>
      <Link href="/admin/users">Users</Link>
      <p>
        Status: {user.status}
        {user.isAdmin ? ", admin" : ""}
        {user.isLocked ? ", locked" : ""}. Two-step sign-in: {user.hasTwoStep ? "on" : "off"}.
      </p>
      {can.has("users.invite") && user.status === "invited" && (
        <Section title="Invitation">
          <ActionForm action={renewInvitationAction} submit="Make a new invitation">
            {id}
            <DeliveryChoice emailEnabled={isEmailEnabled()} />
          </ActionForm>
        </Section>
      )}
      {can.has("users.manage") && user.status !== "anonymized" && (
        <>
          <Section title="Details">
            <ActionForm action={updateUserAction} submit="Save">
              {id}
              <input type="hidden" name="version" value={user.version} />
              <Field label="Name" name="name" defaultValue={user.name} maxLength={100} />
              <Field
                label="Email"
                name="email"
                type="email"
                defaultValue={user.email ?? ""}
                maxLength={254}
              />
            </ActionForm>
          </Section>
          {user.status === "active" && (
            <Section title="Sign-in">
              <p>The user is told when you make a reset link or remove two-step sign-in.</p>
              <ActionForm action={createResetLinkAction} submit="Make a password reset">
                {id}
                <DeliveryChoice emailEnabled={isEmailEnabled()} />
              </ActionForm>
              {user.isLocked && button(unlockUserAction, "Unlock")}
              {user.hasTwoStep && button(removeUserTwoStepAction, "Remove two-step sign-in")}
            </Section>
          )}
        </>
      )}
      {can.has("organization.manage-admins") && user.status === "active" && (
        <Section title="Administration">
          {user.isAdmin
            ? button(removeAdminAction, "Remove administrator")
            : button(addAdminAction, "Make administrator")}
        </Section>
      )}
      {can.has("users.manage") && (
        <Section title="Account">
          {(user.status === "active" || user.status === "invited") &&
            button(deactivateUserAction, "Deactivate")}
          {user.status === "deactivated" && (
            <>
              {button(reactivateUserAction, "Reactivate")}
              <p>Anonymizing removes the name and email address. It can&apos;t be undone.</p>
              {button(anonymizeUserAction, "Anonymize")}
            </>
          )}
        </Section>
      )}
    </Page>
  );
}
