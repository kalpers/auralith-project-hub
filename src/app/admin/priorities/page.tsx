import type { Metadata } from "next";

import { Page } from "@/components/signed-in-page";
import { RankedListAdmin } from "@/components/ranked-list-admin";
import { requirePageAccount } from "@/http/current-actor";
import { loadPrioritiesPage } from "@/http/page-data";

export const metadata: Metadata = { title: "Priorities" };

/** The organization's priorities, highest first, for people who manage lists (16.2, Phase 20 D3). */
export default async function PrioritiesPage() {
  const { actor } = await requirePageAccount();
  const entries = await loadPrioritiesPage(actor);
  return (
    <Page title="Priorities" sidebar="admin">
      <RankedListAdmin
        list="priority"
        noun="Priority"
        entries={entries}
        note="Highest first. Archived priorities stay on the items that have them but can't be chosen for others. A priority is never deleted."
        defaultMeaning="The default is what a new item gets when no priority is chosen."
      />
    </Page>
  );
}
