import type { Metadata } from "next";

import {
  archiveLinkTypeAction,
  changeLinkTypeAction,
  createLinkTypeAction,
} from "@/app/admin/lists/actions";
import { ActionForm } from "@/components/action-form";
import { Badge, Checkbox, Field, List, Notice, Section } from "@/components/fields";
import { Page } from "@/components/signed-in-page";
import { requirePageAccount } from "@/http/current-actor";
import { loadLinkTypesPage } from "@/http/page-data";
import { MAX_LINK_PHRASE } from "@/modules/work-items/item-rules";

export const metadata: Metadata = { title: "Link types" };

/** The organization's link types, for people who manage lists (16.2, Phase 20 D5). */
export default async function LinkTypesPage() {
  const { actor } = await requirePageAccount();
  const types = await loadLinkTypesPage(actor);
  return (
    <Page title="Link types" sidebar="admin">
      <Notice kind="info">
        The four built-in types can be renamed but not archived. Archived types stay on the links that use
        them but can&apos;t be used for new links. Whether a type reads the same both ways can&apos;t change.
      </Notice>
      <List label="Link types">
        {types.map((type) => (
          <li key={type.id} aria-label={`Link type: ${type.name}`} className="px-4">
            <p className="flex flex-wrap items-center gap-2 font-medium">
              {type.name}
              {type.builtIn && <Badge>Built in</Badge>}
              {type.symmetric && <Badge kind="info">Same both ways</Badge>}
              {type.archived && <Badge>Archived</Badge>}
            </p>
            <ActionForm action={changeLinkTypeAction} submit="Save link type">
              <input type="hidden" name="entryId" value={type.id} />
              <input type="hidden" name="version" value={type.version} />
              <Field key={`${type.id}-n-${type.version}`} label={`Name of ${type.name}`} name="name" defaultValue={type.name} maxLength={MAX_LINK_PHRASE} />
              <Field key={`${type.id}-o-${type.version}`} label={`Phrase for ${type.name}`} name="outward" defaultValue={type.outward} maxLength={MAX_LINK_PHRASE} />
              {!type.symmetric && (
                <Field key={`${type.id}-i-${type.version}`} label={`Opposite phrase for ${type.name}`} name="inward" defaultValue={type.inward} maxLength={MAX_LINK_PHRASE} />
              )}
            </ActionForm>
            {!type.builtIn && (
              <ActionForm
                action={archiveLinkTypeAction}
                submit={type.archived ? `Restore ${type.name}` : `Archive ${type.name}`}
                kind="secondary"
              >
                <input type="hidden" name="entryId" value={type.id} />
                <input type="hidden" name="version" value={type.version} />
                <input type="hidden" name="archived" value={type.archived ? "no" : "yes"} />
              </ActionForm>
            )}
          </li>
        ))}
      </List>
      <Section title="Add a link type">
        <ActionForm action={createLinkTypeAction} submit="Add link type">
          <Field label="Name" name="name" maxLength={MAX_LINK_PHRASE} />
          <Field label="Phrase, such as blocks" name="outward" maxLength={MAX_LINK_PHRASE} />
          <Field label="Opposite phrase, such as is blocked by" name="inward" maxLength={MAX_LINK_PHRASE} required={false} />
          <Checkbox name="symmetric" label="Reads the same both ways (uses the first phrase only)" />
        </ActionForm>
      </Section>
    </Page>
  );
}
