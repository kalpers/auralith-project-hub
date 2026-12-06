import { Search, Share2 } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";

import { DateText } from "@/components/dates";
import { Badge, Empty, LinkButton, List, Section } from "@/components/fields";
import { Page } from "@/components/signed-in-page";
import { requirePageAccount } from "@/http/current-actor";
import { loadFiltersPage } from "@/http/page-data";

export const metadata: Metadata = { title: "Saved filters" };

/** My filters and those shared with me (8.4, Phase 14 D20). Each runs under the reader's own access. */
export default async function FiltersPage() {
  const { actor } = await requirePageAccount();
  const { mine, shared } = await loadFiltersPage(actor);

  return (
    <Page
      title="Saved filters"
      actions={
        <LinkButton href="/search" kind="primary">
          <Search aria-hidden size={16} />
          Search items
        </LinkButton>
      }
    >
      <Section title="My filters">
        {mine.length === 0 ? (
          <Empty>No saved filters yet. Search for items, then save the filter.</Empty>
        ) : (
          <List label="My filters">
            {mine.map((filter) => (
              <li key={filter.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                <span className="flex min-w-0 items-center gap-2">
                  <Link href={`/search?filter=${filter.id}`} className="truncate font-medium text-link">
                    {filter.name}
                  </Link>
                  {filter.shared && (
                    <Badge kind="info">
                      <Share2 aria-hidden size={12} className="mr-1" />
                      Shared
                    </Badge>
                  )}
                </span>
                <span className="flex items-center gap-3 text-sm text-muted">
                  <span>
                    Changed <DateText value={filter.updatedAt} />
                  </span>
                  <Link href={`/filters/${filter.id}`} className="text-link">
                    Details<span className="sr-only"> of {filter.name}</span>
                  </Link>
                </span>
              </li>
            ))}
          </List>
        )}
      </Section>
      <Section title="Shared with me">
        {shared.length === 0 ? (
          <Empty>Nobody has shared a filter with you.</Empty>
        ) : (
          <List label="Shared with me">
            {shared.map((filter) => (
              <li key={filter.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                <Link href={`/search?filter=${filter.id}`} className="truncate font-medium text-link">
                  {filter.name}
                </Link>
                <span className="flex items-center gap-3 text-sm text-muted">
                  <span>By {filter.ownerName}</span>
                  <Link href={`/filters/${filter.id}`} className="text-link">
                    Details<span className="sr-only"> of {filter.name}</span>
                  </Link>
                </span>
              </li>
            ))}
          </List>
        )}
      </Section>
    </Page>
  );
}
