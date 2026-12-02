import { ArrowLeft } from "lucide-react";
import type { Metadata } from "next";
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
import { Badge, Field, Notice, Section } from "@/components/fields";
import { Page } from "@/components/signed-in-page";
import { UserStatus } from "@/components/user-status";
import { isEmailEnabled } from "@/config/runtime";
import type { FormAction } from "@/http/action-state";
import { requirePageAccount } from "@/http/current-actor";
import { loadUserPage } from "@/http/page-data";

export const metadata: Metadata = { title: "User" };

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
    <Page
      title={user.name}
      sidebar="admin"
      before={
        <Link
          href="/admin/users"
          className="mb-3 inline-flex min-h-6 items-center gap-1 text-sm text-muted hover:text-fg"
        >
          <ArrowLeft aria-hidden size={16} />
          Users
        </Link>
      }
    >
      <dl className="grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-2 text-sm">
        <dt className="text-muted">Status</dt>
        <dd>
          <UserStatus user={user} />
        </dd>
        <dt className="text-muted">Two-step sign-in</dt>
        <dd>
          <Badge kind={user.hasTwoStep ? "success" : "neutral"}>{user.hasTwoStep ? "on" : "off"}</Badge>
        </dd>
      </dl>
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
              <Notice kind="info">
                The user is told when you make a reset link or remove two-step sign-in.
              </Notice>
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
          {(user.status === "active" || user.status === "invited") && (
            <>
              <p className="text-sm text-muted">
                Deactivating also ends any SBU administrator roles. Memberships and access stay,
                with no effect until the account is reactivated.
              </p>
              {button(deactivateUserAction, "Deactivate")}
            </>
          )}
          {user.status === "deactivated" && (
            <>
              <p className="text-sm">
                Reactivating restores membership of{" "}
                {user.sbuNames.length > 0 ? user.sbuNames.join(", ") : "no SBUs"},{" "}
                {user.groupCount} {user.groupCount === 1 ? "group" : "groups"} and direct roles
                on {user.directGrantCount} {user.directGrantCount === 1 ? "project" : "projects"}.
                SBU administrator roles don&apos;t return.
              </p>
              {button(reactivateUserAction, "Reactivate")}
              <Notice kind="danger">
                Anonymizing removes the name and email address. It can&apos;t be undone.
              </Notice>
              {button(anonymizeUserAction, "Anonymize")}
            </>
          )}
        </Section>
      )}
    </Page>
  );
}
