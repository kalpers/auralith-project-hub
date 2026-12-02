import Link from "next/link";

import { inviteUserAction } from "@/app/admin/actions";
import { ActionForm } from "@/components/action-form";
import { DeliveryChoice } from "@/components/delivery-choice";
import { Field, Page, Section } from "@/components/fields";
import { isEmailEnabled } from "@/config/runtime";
import { requirePageAccount } from "@/http/current-actor";
import { loadUsersPage } from "@/http/page-data";

export default async function UsersPage() {
  const { actor, account } = await requirePageAccount();
  const users = await loadUsersPage(actor);

  return (
    <Page title="Users">
      <Link href="/">Home</Link>
      <table className="mt-4 w-full text-left">
        <thead>
          <tr>
            <th scope="col">Name</th>
            <th scope="col">Email</th>
            <th scope="col">Status</th>
          </tr>
        </thead>
        <tbody>
          {users.map((user) => (
            <tr key={user.id}>
              <td>
                <Link href={`/admin/users/${user.id}`} className="underline">
                  {user.name}
                </Link>
              </td>
              <td>{user.email}</td>
              <td>
                {user.status}
                {user.isAdmin ? ", admin" : ""}
                {user.isLocked ? ", locked" : ""}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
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
