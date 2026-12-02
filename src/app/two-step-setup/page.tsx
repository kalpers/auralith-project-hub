import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { Page } from "@/components/fields";
import { SignOutButton } from "@/components/sign-out-button";
import { TwoStepSetup } from "@/components/two-step-setup";
import { getCurrentActor } from "@/http/current-actor";

export const metadata: Metadata = { title: "Set up two-step sign-in" };

/** Open to anyone signed in, because it is all they can reach until setup is finished. */
export default async function TwoStepSetupPage() {
  if (!(await getCurrentActor())) redirect("/sign-in");

  return (
    <Page title="Set up two-step sign-in">
      <p>Your organization requires two-step sign-in. Set it up to continue.</p>
      <TwoStepSetup />
      <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
        <Link href="/" className="text-link text-sm font-medium">
          Continue when you have saved your recovery codes
        </Link>
        <SignOutButton />
      </div>
    </Page>
  );
}
