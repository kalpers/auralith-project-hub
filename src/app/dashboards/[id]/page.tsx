import { Check, PencilLine } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { z } from "zod";

import { ActionForm } from "@/components/action-form";
import { AutoRefresh } from "@/components/auto-refresh";
import { Checkbox, Empty, Field, LinkButton, Section, Select, TextArea } from "@/components/fields";
import { LiveRefresh } from "@/components/live-refresh";
import { LocalTime } from "@/components/local-time";
import { RefreshButton } from "@/components/search/refresh-button";
import { Page } from "@/components/signed-in-page";
import { requirePageAccount } from "@/http/current-actor";
import { loadDashboardPage, pageId } from "@/http/page-data";
import {
  ACTIVITY_FIRST,
  ACTIVITY_MAX,
  MAX_DASHBOARD_DESCRIPTION,
  MAX_DASHBOARD_NAME,
  MAX_GADGETS,
} from "@/modules/dashboards/dashboard-rules";
import { MAX_SHARES } from "@/modules/filters/saved-filter-rules";

import {
  copyDashboardAction,
  deleteDashboardAction,
  setDashboardSharesAction,
  updateDashboardAction,
} from "../actions";
import { DashboardGrid } from "./dashboard-grid";
import { GadgetBody } from "./gadget-body";
import { GadgetDialog } from "./gadget-dialog";

export const metadata: Metadata = { title: "Dashboard" };

type Query = Record<string, string | string[] | undefined>;
const one = (value: string | string[] | undefined) => (typeof value === "string" ? value : undefined);

/**
 * A dashboard (14.2, 14.3, Phase 16 D16, D17): its gadgets, each worked out for the reader. It doesn't
 * stream; it has Refresh and reads itself again every 5 minutes while the tab is visible. Its owner
 * edits it with `?edit=1`, and their other open tabs follow each change (D30).
 */
export default async function DashboardPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Query>;
}) {
  const { actor } = await requirePageAccount();
  const dashboardId = pageId((await params).id);
  const query = await searchParams;
  const more = one(query.more);
  const limit = Number(one(query.limit));
  const activity =
    more && z.uuid().safeParse(more).success && Number.isInteger(limit)
      ? { gadgetId: more, limit: Math.min(Math.max(limit, ACTIVITY_FIRST), ACTIVITY_MAX) }
      : undefined;
  const { dashboard, options, targets } = await loadDashboardPage(actor, dashboardId, activity);
  const editing = dashboard.mine && one(query.edit) === "1";
  const base = `/dashboards/${dashboard.id}`;
  const shown = (gadgetId: string) => (activity?.gadgetId === gadgetId ? activity.limit : ACTIVITY_FIRST);
  const views = new Map(dashboard.views.map((view) => [view.id, view]));

  const shared = dashboard.shares;
  const isShared = (kind: "groups" | "sbus" | "projects", id: string) => shared?.[kind].some((share) => share.id === id) ?? false;
  // Shares the owner can no longer give stay listed while they are kept, as for filters.
  const merge = <T extends { id: string }>(offered: T[], current: T[]) => [
    ...offered,
    ...current.filter((share) => !offered.some((target) => target.id === share.id)),
  ];

  return (
    <Page
      title={dashboard.name}
      width="wide"
      before={
        <Link href="/dashboards" className="mb-2 inline-block text-sm text-link">
          Dashboards
        </Link>
      }
      actions={
        <>
          <RefreshButton />
          {dashboard.mine &&
            (editing ? (
              <LinkButton href={base} kind="primary">
                <Check aria-hidden size={16} />
                Done editing
              </LinkButton>
            ) : (
              <LinkButton href={`${base}?edit=1`} kind="secondary">
                <PencilLine aria-hidden size={16} />
                Edit
              </LinkButton>
            ))}
        </>
      }
    >
      <AutoRefresh seconds={300} whileVisible />
      {dashboard.mine && <LiveRefresh topic={{ user: "me" }} />}
      <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2 text-sm text-muted">
        <span>{dashboard.mine ? "Your dashboard." : `Shared with you by ${dashboard.ownerName}.`} Each gadget shows only items you can view.</span>
        <span data-testid="dashboard-updated">
          Updated <LocalTime value={dashboard.updatedAt.toISOString()} />
        </span>
      </div>
      {dashboard.description && <p className="mb-4 text-sm break-words whitespace-pre-line">{dashboard.description}</p>}

      {editing && options && (
        <div className="mb-4 flex flex-wrap items-center gap-3">
          {dashboard.gadgets.length >= MAX_GADGETS ? (
            <p className="text-sm text-muted">This dashboard has {MAX_GADGETS} gadgets, the most it can hold.</p>
          ) : (
            <GadgetDialog
              dashboardId={dashboard.id}
              version={dashboard.version}
              options={options}
              trigger="add"
            />
          )}
          <p className="text-sm text-muted">Drag a gadget by its handle, or use its arrow buttons, to move it.</p>
        </div>
      )}

      {dashboard.gadgets.length === 0 ? (
        <Empty>{dashboard.mine ? "No gadgets yet. Choose Edit, then Add gadget." : "This dashboard has no gadgets yet."}</Empty>
      ) : (
        <DashboardGrid
          dashboardId={dashboard.id}
          version={dashboard.version}
          layout={dashboard.layout}
          editing={editing}
          options={options}
          gadgets={dashboard.gadgets.map((place) => {
            const view = views.get(place.id)!;
            return {
              id: place.id,
              column: place.column,
              position: place.position,
              type: place.type,
              title: view.title,
              gadget: place.gadget,
              body: (
                <GadgetBody
                  view={view}
                  moreHref={`${base}?${new URLSearchParams({
                    ...(editing ? { edit: "1" } : {}),
                    more: place.id,
                    limit: String(shown(place.id) + ACTIVITY_FIRST),
                  }).toString()}`}
                />
              ),
            };
          })}
        />
      )}

      {editing && shared && targets && (
        <>
          <Section title="Details">
            <ActionForm action={updateDashboardAction} submit="Save details">
              <input type="hidden" name="dashboardId" value={dashboard.id} />
              <input type="hidden" name="version" value={dashboard.version} />
              <Field label="Name" name="name" maxLength={MAX_DASHBOARD_NAME} defaultValue={dashboard.name} />
              <TextArea
                label="Description (optional)"
                name="description"
                maxLength={MAX_DASHBOARD_DESCRIPTION}
                rows={2}
                defaultValue={dashboard.description}
              />
              <Select
                label="Columns"
                name="layout"
                defaultValue={String(dashboard.layout)}
              >
                <option value="1">One column</option>
                <option value="2">Two columns</option>
                <option value="3">Three columns</option>
              </Select>
              <p className="text-sm text-muted">With fewer columns, gadgets from the columns taken away go to the end of the last one.</p>
            </ActionForm>
          </Section>
          <Section title="Sharing">
            <p className="text-sm text-muted">
              Share with groups and SBUs you belong to, or projects you can browse, up to {MAX_SHARES} in all. Everyone
              sees only the items they can view, and a gadget using a filter not shared with them says so.
            </p>
            <ActionForm action={setDashboardSharesAction} submit="Save sharing">
              <input type="hidden" name="dashboardId" value={dashboard.id} />
              <input type="hidden" name="version" value={dashboard.version} />
              <ShareChoices
                legend="Projects"
                name="projectIds"
                options={merge(
                  targets.projects.map((p) => ({ id: p.id, name: `${p.name} (${p.key})` })),
                  shared.projects.map((p) => ({ id: p.id, name: `${p.name} (${p.key})` })),
                )}
                isShared={(id) => isShared("projects", id)}
              />
              <ShareChoices legend="Groups" name="groupIds" options={merge(targets.groups, shared.groups)} isShared={(id) => isShared("groups", id)} />
              <ShareChoices legend="SBUs" name="sbuIds" options={merge(targets.sbus, shared.sbus)} isShared={(id) => isShared("sbus", id)} />
            </ActionForm>
          </Section>
          <Section title="Delete">
            <p className="text-sm text-muted">Deleting removes it for everyone it is shared with.</p>
            <ActionForm action={deleteDashboardAction} submit="Delete dashboard">
              <input type="hidden" name="dashboardId" value={dashboard.id} />
            </ActionForm>
          </Section>
        </>
      )}

      {!editing && (
        <Section title="Save a copy">
          <p className="text-sm text-muted">A copy is yours and private, with the same gadgets.</p>
          <ActionForm action={copyDashboardAction} submit="Save copy">
            <input type="hidden" name="dashboardId" value={dashboard.id} />
            <Field
              label="Name"
              name="name"
              maxLength={MAX_DASHBOARD_NAME}
              defaultValue={`${dashboard.name} (copy)`.slice(0, MAX_DASHBOARD_NAME)}
            />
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
