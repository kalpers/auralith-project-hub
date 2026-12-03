import type { Metadata } from "next";

import { BoardSettingsEditor } from "@/components/board-settings-editor";
import { LinkButton, Notice } from "@/components/fields";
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
  const { project, settings } = await loadBoardSettingsPage(actor, pageKey((await params).key));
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
    </Page>
  );
}
