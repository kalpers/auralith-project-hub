import type { Metadata } from "next";

import { removeRestrictionAsAdminAction } from "@/app/items/actions";
import { ActionForm } from "@/components/action-form";
import { DateText } from "@/components/dates";
import { Empty, List, Notice } from "@/components/fields";
import { TypeIcon } from "@/components/item-icons";
import { SettingsTabs } from "@/components/settings-tabs";
import { Page } from "@/components/signed-in-page";
import { requirePageAccount } from "@/http/current-actor";
import { loadRestrictedItemsPage, pageKey } from "@/http/page-data";

export const metadata: Metadata = { title: "Restricted items" };

/**
 * Restricted items, for people who administer the project, who may not be able to open them: no
 * summaries (12.6, D24). Removing a restriction is audited and the reporter is told.
 */
export default async function RestrictedItemsPage({ params }: { params: Promise<{ key: string }> }) {
  const { actor } = await requirePageAccount();
  const { project, items } = await loadRestrictedItemsPage(actor, pageKey((await params).key));

  return (
    <Page
      title={`${project.name}: settings`}
      sidebar={{
        project: {
          key: project.key,
          name: project.name,
          color: project.color,
          mayAdminister: true,
          board: project.template !== "basic",
        },
      }}
    >
      <SettingsTabs projectKey={project.key} current="/restricted" openRequests={project.openRequests}
        board={project.template !== "basic"}
      />
      <h2 className="mb-3 text-lg font-semibold">Restricted items</h2>
      <Notice kind="info">
        Only the people chosen can see these items, even administrators. Removing a restriction
        lets everyone who can browse the project see the item, and its reporter is told.
      </Notice>
      {items.length === 0 ? (
        <Empty>No items in this project are restricted.</Empty>
      ) : (
        <List label="Restricted items">
          {items.map((item) => (
            <li key={item.itemId} aria-label={`Restricted: ${item.key}`} className="px-3 py-2 text-sm">
              <p className="flex flex-wrap items-center gap-1.5">
                <TypeIcon icon={item.typeIcon} name={item.typeName} />
                <span className="font-medium">{item.key}</span>
                <span className="text-muted">reported by {item.reporterName}</span>
              </p>
              <p className="text-muted">
                Restricted by {item.setByName} on <DateText value={item.setAt} />
              </p>
              <ActionForm action={removeRestrictionAsAdminAction} submit="Remove restriction">
                <input type="hidden" name="projectId" value={project.id} />
                <input type="hidden" name="itemId" value={item.itemId} />
              </ActionForm>
            </li>
          ))}
        </List>
      )}
    </Page>
  );
}
