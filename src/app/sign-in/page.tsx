import Link from "next/link";
import { redirect } from "next/navigation";

import { Page } from "@/components/fields";
import { SignInForm } from "@/components/sign-in-form";
import { PRODUCT_NAME } from "@/config/product";
import { getCurrentActor } from "@/http/current-actor";
import { safeReturnPath } from "@/http/request-origin";

export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<{ returnTo?: string | string[] }>;
}) {
  if (await getCurrentActor()) redirect("/");
  const { returnTo } = await searchParams;

  return (
    <Page title={`Sign in to ${PRODUCT_NAME}`}>
      <SignInForm returnTo={safeReturnPath(typeof returnTo === "string" ? returnTo : undefined)} />
      <p className="mt-4">
        <Link href="/reset">Forgot your password?</Link>
      </p>
    </Page>
  );
}
