import type { Metadata } from "next";
import Link from "next/link";

import { inviteUserAction } from "@/app/admin/actions";
import { ActionForm } from "@/components/action-form";
import { DeliveryChoice } from "@/components/delivery-choice";
import { Field, Section } from "@/components/fields";
import { Page } from "@/components/signed-in-page";
import { SortableTable } from "@/components/sortable-table";
import { UserStatus, userStatusText } from "@/components/user-status";
import { isEmailEnabled } from "@/config/runtime";
import { requirePageAccount } from "@/http/current-actor";
import { loadUsersPage } from "@/http/page-data";

export const metadata: Metadata = { title: "Users" };

export default async function UsersPage() {
  const { actor, account } = await requirePageAccount();
  const users = await loadUsersPage(actor);

  return (
    <Page title="Users" sidebar="admin" width="wide">
      <SortableTable
        label="Users"
        headers={["Name", "Email", "Status"]}
        rows={users.map((user) => ({
          id: user.id,
          keys: [user.name, user.email ?? "", userStatusText(user)],
          cells: [
            <Link key="name" href={`/admin/users/${user.id}`} className="text-link font-medium">
              {user.name}
            </Link>,
            <span key="email" className="break-all">
              {user.email}
            </span>,
            <UserStatus key="status" user={user} />,
          ],
        }))}
      />
      {account.permissions.includes("users.invite") && (
        <Section title="Invite someone">
          <ActionForm action={inviteUserAction} submit="Invite">
            <Field label="Name" name="name" maxLength={100} />
            <Field label="Email" name="email" type="email" maxLength={254} />
            <DeliveryChoice emailEnabled={isEmailEnabled()} />
          </ActionForm>
        </Section>
      )}
    </Page>
  );
}
