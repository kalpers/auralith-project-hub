import { randomUUID } from "node:crypto";

import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { moveItemAction } from "@/app/items/lifecycle-actions";
import { ActionForm } from "@/components/action-form";
import { Button, LinkButton, Notice, Select } from "@/components/fields";
import { Page } from "@/components/signed-in-page";
import { requirePageAccount } from "@/http/current-actor";
import { loadItemMovePage, pageText } from "@/http/page-data";
import { parseItemKey } from "@/modules/work-items/item-rules";

export const metadata: Metadata = { title: "Move item" };

const BLOCKED = {
  "same-project": "The item is already in this project.",
  subtask: "A subtask moves with its parent. Move the parent item instead.",
  "type-unavailable": "That project doesn't use this item's type, or one of its subtasks' types.",
  "too-many-subtasks": "This item has too many subtasks to move at once.",
} as const;

/**
 * Moves an item to another project (2.8, Phase 18 D13): choose the project, read what the item gives
 * up, then confirm. The item gets a new key there, and the old key keeps leading to it.
 */
export default async function MoveItemPage({
  params,
  searchParams,
}: {
  params: Promise<{ key: string }>;
  searchParams: Promise<{ to?: string | string[] }>;
}) {
  const { actor } = await requirePageAccount();
  const key = parseItemKey(decodeURIComponent((await params).key));
  if (!key) notFound();
  const to = pageText((await searchParams).to, 10);
  const { item, targets, chosen, preview } = await loadItemMovePage(actor, key, to);

  return (
    <Page title={`Move ${item.key}`}>
      <p className="mb-4">
        The item keeps its history, comments, work logs, attachments and links, gets a new key in the other
        project, and {item.key} keeps leading to it.
      </p>
      {targets.length === 0 ? (
        <Notice kind="warning">You can&apos;t create items in any other project.</Notice>
      ) : (
        <form method="get" className="mb-6 flex flex-wrap items-end gap-3">
          <Select label="Move to" name="to" defaultValue={chosen?.key ?? ""}>
            <option value="" disabled>
              Choose a project
            </option>
            {targets.map((target) => (
              <option key={target.id} value={target.key}>
                {target.key} · {target.name}
              </option>
            ))}
          </Select>
          <Button kind="secondary">Show what changes</Button>
        </form>
      )}
      {preview && chosen && (
        <section aria-labelledby="changes">
          <h2 id="changes" className="mb-2 text-lg font-semibold">
            Moving to {chosen.key}
          </h2>
          {preview.blocked ? (
            <Notice kind="danger">{BLOCKED[preview.blocked]}</Notice>
          ) : (
            <>
              {preview.drops.length === 0 ? (
                <p>Nothing about the item changes, apart from its key.</p>
              ) : (
                <>
                  <p>These are given up or changed when you move it:</p>
                  <ul className="my-2 list-disc pl-6" aria-label="What changes">
                    {preview.drops.map((drop, index) => (
                      <li key={`${drop.kind}-${index}`}>
                        {drop.kind === "component" && <>Component: {drop.label}</>}
                        {drop.kind === "version" && <>Version: {drop.label}</>}
                        {drop.kind === "field" && <>Field not used there: {drop.label}</>}
                        {drop.kind === "epic" && <>The epic it belongs to</>}
                        {drop.kind === "sprint" && <>Its sprint</>}
                        {drop.kind === "assignee" && <>{drop.label} can&apos;t be assigned items there</>}
                        {drop.kind === "status" && <>Status: {drop.label}</>}
                      </li>
                    ))}
                  </ul>
                </>
              )}
              {preview.subtasks > 0 && (
                <p className="text-sm text-muted">Its {preview.subtasks} subtasks move with it.</p>
              )}
              <ActionForm action={moveItemAction} submit="Move the item">
                <input type="hidden" name="itemId" value={item.id} />
                <input type="hidden" name="targetProjectId" value={chosen.id} />
                <input type="hidden" name="requestKey" value={randomUUID()} />
              </ActionForm>
            </>
          )}
        </section>
      )}
      <LinkButton href={`/items/${item.key}`} kind="secondary">
        Cancel
      </LinkButton>
    </Page>
  );
}
