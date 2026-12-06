import { Search } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";

import {
  copyFilterAction,
  deleteFilterAction,
  renameFilterAction,
  setFilterSharesAction,
} from "@/app/search/actions";
import { ActionForm } from "@/components/action-form";
import { Checkbox, Field, LinkButton, Notice, Section } from "@/components/fields";
import { Page } from "@/components/signed-in-page";
import { requirePageAccount } from "@/http/current-actor";
import { loadFilterPage, pageId } from "@/http/page-data";
import { MAX_SHARES } from "@/modules/filters/saved-filter-rules";

export const metadata: Metadata = { title: "Saved filter" };

/**
 * A saved filter (8.4, Phase 14 D20, D21): its text unless it names something the reader can't view
 * (C4). Its owner renames, shares and deletes it; anyone it's shared with may copy it.
 */
export default async function FilterPage({ params }: { params: Promise<{ id: string }> }) {
  const { actor } = await requirePageAccount();
  const filterId = pageId((await params).id);
  const { filter, targets } = await loadFilterPage(actor, filterId);
  const shared = filter.shares;
  const isShared = (kind: "groups" | "sbus" | "projects", id: string) => shared?.[kind].some((share) => share.id === id) ?? false;
  // Shares the owner can no longer give stay listed while they are kept (D21).
  const merge = <T extends { id: string }>(offered: T[], current: T[]) => [
    ...offered,
    ...current.filter((share) => !offered.some((target) => target.id === share.id)),
  ];

  return (
    <Page
      title={filter.name}
      before={
        <Link href="/filters" className="mb-2 inline-block text-sm text-link">
          Saved filters
        </Link>
      }
      actions={
        <LinkButton href={`/search?filter=${filter.id}`} kind="primary">
          <Search aria-hidden size={16} />
          Run filter
        </LinkButton>
      }
    >
      <p className="text-sm text-muted">{filter.mine ? "Your filter." : `Shared with you by ${filter.ownerName}.`}</p>
      {filter.query === null ? (
        <Notice kind="info">
          This filter refers to projects or items you can&apos;t view. You can run it, and it shows only what you can
          view.
        </Notice>
      ) : (
        <pre className="mt-3 overflow-x-auto rounded-md border border-line bg-sidebar p-3 font-mono text-sm whitespace-pre-wrap">
          {filter.query || "(every item you can view)"}
        </pre>
      )}

      {filter.mine && shared && targets && (
        <>
          <Section title="Name">
            <ActionForm action={renameFilterAction} submit="Rename">
              <input type="hidden" name="filterId" value={filter.id} />
              <input type="hidden" name="version" value={filter.version} />
              <Field label="Name" name="name" maxLength={100} defaultValue={filter.name} />
            </ActionForm>
          </Section>
          <Section title="Sharing">
            <p className="text-sm text-muted">
              Share with groups and SBUs you belong to, or projects you can browse, up to {MAX_SHARES} in all. Everyone
              sees only the items they can view.
            </p>
            <ActionForm action={setFilterSharesAction} submit="Save sharing">
              <input type="hidden" name="filterId" value={filter.id} />
              <input type="hidden" name="version" value={filter.version} />
              <ShareChoices legend="Projects" name="projectIds" options={merge(targets.projects.map((p) => ({ id: p.id, name: `${p.name} (${p.key})` })), shared.projects.map((p) => ({ id: p.id, name: `${p.name} (${p.key})` })))} isShared={(id) => isShared("projects", id)} />
              <ShareChoices legend="Groups" name="groupIds" options={merge(targets.groups, shared.groups)} isShared={(id) => isShared("groups", id)} />
              <ShareChoices legend="SBUs" name="sbuIds" options={merge(targets.sbus, shared.sbus)} isShared={(id) => isShared("sbus", id)} />
            </ActionForm>
          </Section>
          <Section title="Delete">
            <p className="text-sm text-muted">Deleting takes it off every board and backlog that uses it.</p>
            <ActionForm action={deleteFilterAction} submit="Delete filter">
              <input type="hidden" name="filterId" value={filter.id} />
            </ActionForm>
          </Section>
        </>
      )}

      {!filter.mine && filter.query !== null && (
        <Section title="Save a copy">
          <ActionForm action={copyFilterAction} submit="Save copy">
            <input type="hidden" name="filterId" value={filter.id} />
            <Field label="Name" name="name" maxLength={100} defaultValue={`${filter.name} (copy)`} />
          </ActionForm>
        </Section>
      )}
    </Page>
  );
}

function ShareChoices({
  legend,
  name,
  options,
  isShared,
}: {
  legend: string;
  name: string;
  options: { id: string; name: string }[];
  isShared: (id: string) => boolean;
}) {
  return (
    <fieldset className="w-full">
      <legend className="mb-1 text-sm font-semibold">{legend}</legend>
      {options.length === 0 ? (
        <p className="text-sm text-muted">None to share with.</p>
      ) : (
        <div className="grid gap-1 sm:grid-cols-2">
          {options.map((option) => (
            <Checkbox key={option.id} name={name} value={option.id} defaultChecked={isShared(option.id)} label={option.name} />
          ))}
        </div>
      )}
    </fieldset>
  );
}
