import type { Metadata } from "next";

import { Page } from "@/components/signed-in-page";
import { RankedListAdmin } from "@/components/ranked-list-admin";
import { requirePageAccount } from "@/http/current-actor";
import { loadResolutionsPage } from "@/http/page-data";

export const metadata: Metadata = { title: "Resolutions" };

/** The organization's resolutions, for people who manage lists (16.2, Phase 20 D4). */
export default async function ResolutionsPage() {
  const { actor } = await requirePageAccount();
  const entries = await loadResolutionsPage(actor);
  return (
    <Page title="Resolutions" sidebar="admin">
      <RankedListAdmin
        list="resolution"
        noun="Resolution"
        entries={entries}
        note="An item that moves into a done status gets a resolution. Archived resolutions stay on the items that have them but can't be chosen again."
        defaultMeaning="The default is the resolution an item gets when it moves to done without one chosen."
      />
    </Page>
  );
}
