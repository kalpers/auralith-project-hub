import type { Metadata } from "next";
import Link from "next/link";
import { z } from "zod";

import { BulkEditForm } from "@/components/bulk-edit-form";
import { Empty, Notice } from "@/components/fields";
import { Page } from "@/components/signed-in-page";
import { requirePageAccount } from "@/http/current-actor";
import { loadBulkNewPage } from "@/http/page-data";
import { MAX_FILTER_TEXT } from "@/modules/filters/filter-language";
import { MAX_BULK_ITEMS } from "@/modules/filters/saved-filter-rules";

export const metadata: Metadata = { title: "Bulk edit" };

const one = (value: string | string[] | undefined) => (typeof value === "string" ? value : undefined);

/**
 * Chooses changes for items chosen on a list, or every result of a filter up to 1,000 (8.6, D25,
 * D26). Only items the person can view are counted.
 */
export default async function BulkNewPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { actor } = await requirePageAccount();
  const query = await searchParams;
  const itemIds = (one(query.ids) ?? "")
    .split(",")
    .filter((id) => z.uuid().safeParse(id).success)
    .slice(0, MAX_BULK_ITEMS);
  const filterParam = one(query.filter);
  const filterId = filterParam && z.uuid().safeParse(filterParam).success ? filterParam : null;
  const text = (one(query.q) ?? "").slice(0, MAX_FILTER_TEXT);
  const chosen = itemIds.length > 0;
  const options = await loadBulkNewPage(actor, { itemIds: chosen ? itemIds : null, text, filterId });
  const back = filterId ? `/search?filter=${filterId}` : `/search?q=${encodeURIComponent(text)}`;

  return (
    <Page
      title="Bulk edit"
      before={
        <Link href={back} className="mb-2 inline-block text-sm text-link">
          Back to the list
        </Link>
      }
    >
      {options.count === 0 ? (
        <Empty>There are no items to change.</Empty>
      ) : (
        <>
          <p className="mb-2">
            {options.count === 1 ? "1 item" : `${options.count} items`}
            {chosen ? " chosen" : " matching the filter"}
            {options.projects.length > 0 && ` in ${options.projects.map((project) => project.key).join(", ")}`}.
          </p>
          {!chosen && options.count >= MAX_BULK_ITEMS && (
            <Notice kind="warning">Only the first 1,000 results are changed. Run it again for the rest.</Notice>
          )}
          <BulkEditForm
            options={options}
            selection={{ itemIds: chosen ? options.itemIds : [], text, filterId: chosen ? null : filterId }}
          />
        </>
      )}
    </Page>
  );
}
