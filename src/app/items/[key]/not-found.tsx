import type { Metadata } from "next";

import { RequestAccessForm } from "@/components/request-access-form";
import { LinkButton } from "@/components/fields";
import { Page } from "@/components/signed-in-page";

export const metadata: Metadata = { title: "Item not found" };

/**
 * The same screen for an item that doesn't exist, one in a project the reader can't browse, and a
 * restricted one (D4). Asking for access gives the same answer in every case (D25).
 */
export default function ItemNotFound() {
  return (
    <Page title="Item not found">
      <p>
        This item doesn&apos;t exist, or you don&apos;t have access to it. If you think you should,
        you can ask for access.
      </p>
      <RequestAccessForm />
      <LinkButton href="/projects">Go to projects</LinkButton>
    </Page>
  );
}
