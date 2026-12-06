import type { Metadata } from "next";

import { BoardSettingsEditor } from "@/components/board-settings-editor";
import { ActionForm } from "@/components/action-form";
import { LinkButton, Notice, Section, Select } from "@/components/fields";
import { setBoardCardFieldsAction } from "@/app/items/field-actions";
import { setQuickFiltersAction } from "@/app/search/actions";
import { MAX_QUICK_FILTERS } from "@/modules/filters/saved-filter-rules";
import { FIELD_TYPE_LABELS, MAX_CARD_FIELDS } from "@/modules/fields/field-rules";
import { SettingsTabs } from "@/components/settings-tabs";
import { Page } from "@/components/signed-in-page";
import { requirePageAccount } from "@/http/current-actor";
import { loadBoardSettingsPage, pageKey } from "@/http/page-data";

export const metadata: Metadata = { title: "Board settings" };

/**
 * A Scrum or Kanban board's columns, the statuses in each, Kanban limits and when Done items leave
 * the board, for people who administer the project (D5 to D7). Basic projects have no board.
 */
export default async function BoardSettingsPage({ params }: { params: Promise<{ key: string }> }) {
  const { actor } = await requirePageAccount();
  const { project, settings, cardFields, quickFilters } = await loadBoardSettingsPage(actor, pageKey((await params).key));
  const offStatuses = settings.statuses.length - new Set(settings.columns.flatMap((c) => c.statusIds)).size;

  return (
    <Page
      title={`${project.name}: settings`}
      sidebar={{
        project: { key: project.key, name: project.name, color: project.color, mayAdminister: true, board: true },
      }}
      actions={
        <LinkButton kind="secondary" href={`/projects/${project.key}/board`}>
          Open the board
        </LinkButton>
      }
    >
      <SettingsTabs projectKey={project.key} current="/board" openRequests={project.openRequests} board />
      <h2 className="mb-3 text-lg font-semibold">
        {settings.board.kind === "kanban" ? "Kanban board" : "Scrum board"}
      </h2>
      {offStatuses > 0 && (
        <Notice kind="info">
          {offStatuses === 1 ? "1 status isn't" : `${offStatuses} statuses aren't`} on the board
          {settings.offBoardItems > 0 &&
            `, holding ${settings.offBoardItems === 1 ? "1 item" : `${settings.offBoardItems} items`} you can see`}
          . Those items are only in the Items list.
        </Notice>
      )}
      <BoardSettingsEditor
        projectId={settings.project.id}
        kind={settings.board.kind}
        version={settings.board.version}
        columns={settings.columns}
        statuses={settings.statuses}
        hideDoneAfterDays={settings.board.hideDoneAfterDays}
        backlogEnabled={settings.board.backlogEnabled}
      />
      <Section title="Fields on cards">
        <p className="text-sm text-muted">
          Up to {MAX_CARD_FIELDS} custom fields this project uses, shown on cards that have a value.
        </p>
        {cardFields.choices.length === 0 ? (
          <Notice kind="info">This project uses no custom fields yet. Choose some on the Fields tab.</Notice>
        ) : (
          <ActionForm action={setBoardCardFieldsAction} submit="Save card fields">
            <input type="hidden" name="projectId" value={settings.project.id} />
            {cardFields.chosen.map((id) => (
              <input key={id} type="hidden" name="shownId" value={id} />
            ))}
            {Array.from({ length: MAX_CARD_FIELDS }, (_, index) => (
              <Select
                key={`${index}-${cardFields.chosen.join()}`}
                label={`Card field ${index + 1}`}
                name="fieldId"
                defaultValue={cardFields.chosen[index] ?? ""}
              >
                <option value="">None</option>
                {cardFields.choices.map((field) => (
                  <option key={field.id} value={field.id}>
                    {field.name} ({FIELD_TYPE_LABELS[field.type]})
                  </option>
                ))}
              </Select>
            ))}
          </ActionForm>
        )}
      </Section>
      <Section title="Quick filters">
        <p className="text-sm text-muted">
          Up to {MAX_QUICK_FILTERS} saved filters shared with this project, shown beside the built-in quick filters on the
          board and backlog. Each person sees only the items they can view.
        </p>
        {quickFilters.offered.length === 0 ? (
          <Notice kind="info">No saved filters are shared with this project yet. Share one from its Details screen.</Notice>
        ) : (
          <ActionForm action={setQuickFiltersAction} submit="Save quick filters">
            <input type="hidden" name="projectId" value={settings.project.id} />
            {Array.from({ length: MAX_QUICK_FILTERS }, (_, index) => (
              <Select
                key={`${index}-${quickFilters.chosen.join()}`}
                label={`Quick filter ${index + 1}`}
                name="filterIds"
                defaultValue={quickFilters.chosen[index] ?? ""}
              >
                <option value="">None</option>
                {quickFilters.offered.map((filter) => (
                  <option key={filter.id} value={filter.id}>
                    {filter.name} (by {filter.ownerName})
                  </option>
                ))}
              </Select>
            ))}
          </ActionForm>
        )}
      </Section>
    </Page>
  );
}
