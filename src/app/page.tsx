import Link from "next/link";

import { dismissNoticeAction } from "@/app/account/actions";
import { ActionForm } from "@/components/action-form";
import { Page, Section } from "@/components/fields";
import { SignOutButton } from "@/components/sign-out-button";
import { PRODUCT_NAME } from "@/config/product";
import { requirePageAccount } from "@/http/current-actor";
import { noticeText } from "@/modules/auth/account-emails";

export default async function HomePage() {
  const { account } = await requirePageAccount();
  const can = new Set<string>(account.permissions);

  return (
    <Page title={PRODUCT_NAME}>
      <p>Signed in as {account.name}.</p>
      {account.notices.length > 0 && (
        <Section title="Security notices">
          {account.notices.map((notice) => (
            <div key={notice.id}>
              <p>
                {notice.createdAt.toISOString().slice(0, 10)}: {noticeText(notice.kind)}
              </p>
              <ActionForm action={dismissNoticeAction} submit="Dismiss">
                <input type="hidden" name="noticeId" value={notice.id} />
              </ActionForm>
            </div>
          ))}
        </Section>
      )}
      <nav aria-label="Main">
        <ul className="my-4 underline">
          <li>
            <Link href="/account">My account</Link>
          </li>
          {can.has("users.view") && (
            <li>
              <Link href="/admin/users">Users</Link>
            </li>
          )}
          {can.has("organization.manage-settings") && (
            <li>
              <Link href="/admin/settings">Organization settings</Link>
            </li>
          )}
        </ul>
      </nav>
      <SignOutButton />
    </Page>
  );
}
