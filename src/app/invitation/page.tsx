import type { Metadata } from "next";

import { acceptInvitationAction } from "@/app/public-actions";
import { Page } from "@/components/fields";
import { LinkPasswordForm } from "@/components/link-password-form";
import { PRODUCT_NAME } from "@/config/product";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Join" };

export default function InvitationPage() {
  return (
    <Page title={`Join ${PRODUCT_NAME}`}>
      <LinkPasswordForm action={acceptInvitationAction} />
    </Page>
  );
}
