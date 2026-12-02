import type { Metadata } from "next";

import { requestResetAction } from "@/app/public-actions";
import { ActionForm } from "@/components/action-form";
import { Field, Page } from "@/components/fields";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Reset your password" };

export default function ResetPage() {
  return (
    <Page title="Reset your password">
      <ActionForm action={requestResetAction} submit="Send a link" hideWhenDone>
        <Field label="Email" name="email" type="email" autoComplete="username" />
      </ActionForm>
    </Page>
  );
}
