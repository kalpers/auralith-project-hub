import type { Metadata } from "next";

import { completeResetAction } from "@/app/public-actions";
import { Page } from "@/components/fields";
import { LinkPasswordForm } from "@/components/link-password-form";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Choose a new password" };

export default function CompleteResetPage() {
  return (
    <Page title="Choose a new password">
      <LinkPasswordForm action={completeResetAction} />
    </Page>
  );
}
