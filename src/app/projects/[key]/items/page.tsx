import { Plus, Upload } from "lucide-react";
import type { Metadata } from "next";

import { LinkButton, Notice } from "@/components/fields";
import { LiveRefresh } from "@/components/live-refresh";
import { SearchScreen } from "@/components/search/search-screen";
import { Page } from "@/components/signed-in-page";
import { requirePageAccount } from "@/http/current-actor";
import { loadProjectPage, loadSearchPage, pageKey } from "@/http/page-data";
import { screenLimitWait, waitText } from "@/http/rate-limits";
import { parseSearchAddress } from "@/http/search-address";

export const metadata: Metadata = { title: "Items" };

/**
 * A project's items, for anyone who can browse it: the search list with the project fixed (Phase 14
 * D15). Only items the reader can view are listed or counted. Kept current by the project's live
 * stream.
 */
export default async function ItemsPage({
  params,
  searchParams,
}: {
  params: Promise<{ key: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { actor } = await requirePageAccount();
  const key = pageKey((await params).key);
  const address = parseSearchAddress(await searchParams);
  const { project } = await loadProjectPage(actor, key);
  const wait = await screenLimitWait(actor, "search");
  if (wait > 0) {
    return (
      <Page title="Items" width="wide">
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
      projectKey: key,
    },
    address.open,
  );
  const mayCreate = project.permissions.includes("items.create");

  return (
    <Page
      title="Items"
      width="wide"
      sidebar={{
        project: {
          key: project.key,
          name: project.name,
          color: project.color,
          mayAdminister: project.permissions.includes("project.administer"),
          board: project.template !== "basic",
        },
      }}
      actions={
        mayCreate && (
          <>
            <LinkButton kind="secondary" href={`/projects/${project.key}/import`}>
              <Upload aria-hidden size={16} />
              Import CSV
            </LinkButton>
            <LinkButton kind="primary" href={`/projects/${project.key}/items/new`}>
              <Plus aria-hidden size={16} />
              Create item
            </LinkButton>
          </>
        )
      }
    >
      <LiveRefresh topic={{ project: project.id }} />
      <SearchScreen path={`/projects/${project.key}/items`} address={address} data={data} live projectKey={project.key} />
    </Page>
  );
}
