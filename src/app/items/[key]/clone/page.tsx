import { randomUUID } from "node:crypto";

import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { cloneItemAction } from "@/app/items/lifecycle-actions";
import { ActionForm } from "@/components/action-form";
import { Checkbox, Field, LinkButton, Notice, Select } from "@/components/fields";
import { Page } from "@/components/signed-in-page";
import { requirePageAccount } from "@/http/current-actor";
import { loadItemClonePage } from "@/http/page-data";
import { MAX_SUMMARY, parseItemKey } from "@/modules/work-items/item-rules";

export const metadata: Metadata = { title: "Clone item" };

/**
 * Copies an item (2.7, Phase 18 D9 to D12), for anyone who can view it and create items in the
 * project the copy goes to. Comments, history, work logs and attachments are never copied.
 */
export default async function CloneItemPage({ params }: { params: Promise<{ key: string }> }) {
  const { actor } = await requirePageAccount();
  const key = parseItemKey(decodeURIComponent((await params).key));
  if (!key) notFound();
  const { item, targets } = await loadItemClonePage(actor, key);
  const own = targets.find((target) => target.id === item.project.id);

  return (
    <Page title={`Clone ${item.key}`}>
      <p className="mb-4">
        The copy gets the summary, description, fields, labels and dates of {item.key}. It starts in the first
        status of the workflow, and you are its reporter. Comments, history, work logs and attachments are not
        copied.
      </p>
      {targets.length === 0 ? (
        <Notice kind="warning">You can&apos;t create items in any project, so there is nowhere to put a copy.</Notice>
      ) : (
        <ActionForm action={cloneItemAction} submit="Create the copy">
          <input type="hidden" name="itemId" value={item.id} />
          <input type="hidden" name="requestKey" value={randomUUID()} />
          <Field label="Summary" name="summary" defaultValue={item.summary} maxLength={MAX_SUMMARY} required />
          {item.level !== "subtask" && (
            <Select label="Project" name="targetProjectId" defaultValue={own?.id ?? targets[0].id}>
              {targets.map((target) => (
                <option key={target.id} value={target.id}>
                  {target.key} · {target.name}
                </option>
              ))}
            </Select>
          )}
          {item.level !== "subtask" && <Checkbox name="includeSubtasks" label="Copy the subtasks too" defaultChecked />}
          <Checkbox name="includeLinks" label="Copy the links to other items you can view" />
          <p className="text-sm text-muted">
            In another project, components, versions, the epic and the sprint are not copied, and fields that
            project doesn&apos;t use stay behind.
          </p>
        </ActionForm>
      )}
      <LinkButton href={`/items/${item.key}`} kind="secondary">
        Cancel
      </LinkButton>
    </Page>
  );
}
