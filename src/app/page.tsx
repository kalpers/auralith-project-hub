import { ShieldAlert } from "lucide-react";
import type { Metadata } from "next";

import { dismissNoticeAction } from "@/app/account/actions";
import { ActionForm } from "@/components/action-form";
import { DateText } from "@/components/dates";
import { Notice, Section } from "@/components/fields";
import { Page } from "@/components/signed-in-page";
import { requirePageAccount } from "@/http/current-actor";
import { noticeText } from "@/modules/auth/account-emails";

export const metadata: Metadata = { title: "Home" };

/** Home (Phase 3, D9): a welcome and security notices, until "Your work" arrives in Phase 17. */
export default async function HomePage() {
  const { account } = await requirePageAccount();

  return (
    <Page title={`Welcome, ${account.name}`}>
      {account.notices.length > 0 && (
        <Section title="Security notices">
          {account.notices.map((notice) => (
            <Notice key={notice.id} kind="warning">
              <div className="flex flex-wrap items-start justify-between gap-x-4">
                <p className="flex items-start gap-2">
                  <ShieldAlert aria-hidden size={18} className="mt-0.5 shrink-0 text-warning" />
                  <span>
                    <DateText value={notice.createdAt} />: {noticeText(notice.kind)}
                  </span>
                </p>
                <ActionForm action={dismissNoticeAction} submit="Dismiss">
                  <input type="hidden" name="noticeId" value={notice.id} />
                </ActionForm>
              </div>
            </Notice>
          ))}
        </Section>
      )}
    </Page>
  );
}
