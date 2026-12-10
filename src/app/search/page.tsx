import { Filter } from "lucide-react";
import type { Metadata } from "next";

import { LinkButton, Notice } from "@/components/fields";
import { SearchScreen } from "@/components/search/search-screen";
import { Page } from "@/components/signed-in-page";
import { requirePageAccount } from "@/http/current-actor";
import { loadSearchPage } from "@/http/page-data";
import { screenLimitWait, waitText } from "@/http/rate-limits";
import { parseSearchAddress } from "@/http/search-address";

export const metadata: Metadata = { title: "Search" };

/**
 * Items across every project the reader can browse, by filter (8.1 to 8.5, Phase 14 D14). Results,
 * counts and order use only items the reader can view (C3).
 */
export default async function SearchPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { actor } = await requirePageAccount();
  const address = parseSearchAddress(await searchParams);
  const wait = await screenLimitWait(actor, "search");
  if (wait > 0) {
    return (
      <Page title="Search" width="wide">
        <Notice kind="warning">Too many searches. Try again {waitText(wait)}.</Notice>
      </Page>
    );
  }
  const data = await loadSearchPage(
    actor,
    {
      text: address.q ?? undefined,
      filterId: address.filter ?? undefined,
      columns: address.columns,
      page: address.page,
      bulkJobId: address.bulk ?? undefined,
    },
    address.open,
  );

  return (
    <Page
      title={data.filter ? data.filter.name : "Search"}
      width="wide"
      actions={
        <LinkButton href="/filters">
          <Filter aria-hidden size={16} />
          Saved filters
        </LinkButton>
      }
    >
      <SearchScreen path="/search" address={address} data={data} live={false} />
    </Page>
  );
}
