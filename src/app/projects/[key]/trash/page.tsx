import type { Metadata } from "next";
import Link from "next/link";

import { restoreItemAction } from "@/app/items/lifecycle-actions";
import { ActionForm } from "@/components/action-form";
import { DateText } from "@/components/dates";
import { Empty, List } from "@/components/fields";
import { TypeIcon } from "@/components/item-icons";
import { Page } from "@/components/signed-in-page";
import { requirePageAccount } from "@/http/current-actor";
import { loadTrashPage, pageKey } from "@/http/page-data";

export const metadata: Metadata = { title: "Trash" };

/**
 * A project's trash (2.10, Phase 18 D19), for people who can delete items there. Anyone else gets
 * the same not found as for a missing project.
 */
export default async function TrashPage({ params }: { params: Promise<{ key: string }> }) {
  const { actor } = await requirePageAccount();
  const trash = await loadTrashPage(actor, pageKey((await params).key));

  return (
    <Page
      title={`Trash · ${trash.project.name}`}
      sidebar={{
        project: {
          key: trash.project.key,
          name: trash.project.name,
          color: trash.project.color,
          mayAdminister: false,
          board: trash.project.template !== "basic",
        },
      }}
    >
      <p className="mb-4">
        Deleted items stay here for {trash.days} days, then they are removed for good, with their history,
        comments and files.
      </p>
      {trash.rows.length === 0 ? (
        <Empty>The trash is empty.</Empty>
      ) : (
        <List label="Deleted items">
          {trash.rows.map((row) => (
            <li key={row.id} className="flex flex-wrap items-center gap-3 px-3 py-2 text-sm">
              <TypeIcon icon={row.typeIcon} name={row.typeName} />
              <span className="font-medium">{row.key}</span>
              <span className="min-w-0 flex-1 break-words">{row.summary}</span>
              <span className="text-muted">
                Deleted by {row.deletedByName} on <DateText value={row.deletedAt} />, {row.daysLeft}{" "}
                {row.daysLeft === 1 ? "day" : "days"} left
              </span>
              <ActionForm action={restoreItemAction} submit="Restore" kind="secondary">
                <input type="hidden" name="itemId" value={row.id} />
              </ActionForm>
            </li>
          ))}
        </List>
      )}
      <p className="mt-4 text-sm">
        <Link href={`/projects/${trash.project.key}/items`} className="text-link">
          Back to the project&apos;s items
        </Link>
      </p>
    </Page>
  );
}
