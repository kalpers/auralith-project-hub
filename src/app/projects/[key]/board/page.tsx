import { Plus, Settings } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";

import { BoardView } from "@/components/board-view";
import { LinkButton } from "@/components/fields";
import { SprintBanner } from "@/components/sprint-forms";
import { Page } from "@/components/signed-in-page";
import { requirePageAccount } from "@/http/current-actor";
import { loadBoardPage, pageKey } from "@/http/page-data";
import { parseBoardView } from "@/modules/boards/board-rules";

export const metadata: Metadata = { title: "Board" };

/**
 * A Scrum or Kanban project's board (area 4), for anyone who can browse the project: cards are only
 * items the reader can view (`README.md` 6). Kept current by the project's live stream (4.6, D20), one card at a time (Phase 8 D23).
 */
export default async function BoardPage({
  params,
  searchParams,
}: {
  params: Promise<{ key: string }>;
  searchParams: Promise<{ lanes?: string | string[]; filter?: string | string[]; cards?: string | string[] }>;
}) {
  const { actor } = await requirePageAccount();
  const key = pageKey((await params).key);
  const view = parseBoardView(await searchParams);
  const board = await loadBoardPage(actor, key, view);
  const { project } = board;
  const mayAdminister = board.permissions.includes("project.administer");
  const hidden = board.board.hideDoneAfterDays;

  return (
    <Page
      title="Board"
      width="full"
      sidebar={{
        project: { key: project.key, name: project.name, color: project.color, mayAdminister, board: true },
      }}
      actions={
        <div className="flex flex-wrap gap-2">
          {board.permissions.includes("items.create") && (
            <LinkButton kind="primary" href={`/projects/${project.key}/items/new`}>
              <Plus aria-hidden size={16} />
              Create item
            </LinkButton>
          )}
          {mayAdminister && (
            <LinkButton kind="secondary" href={`/projects/${project.key}/settings/board`}>
              <Settings aria-hidden size={16} />
              Board settings
            </LinkButton>
          )}
        </div>
      }
    >
      {board.board.kind === "scrum" && (
        <SprintBanner
          sprint={board.sprint}
          mayManage={board.permissions.includes("sprints.manage")}
          backlogHref={`/projects/${project.key}/backlog`}
        />
      )}
      {board.backlogColumn && (
        <p className="mb-3 text-sm text-muted">
          The first column, {board.backlogColumn}, is on the{" "}
          <Link href={`/projects/${project.key}/backlog`} className="text-link">
            backlog
          </Link>
          .
        </p>
      )}
      {(hidden !== null || board.offBoard > 0) && (
        <p className="mb-3 text-sm text-muted">
          {hidden !== null && `Done items are hidden ${hidden === 1 ? "a day" : `${hidden} days`} after they were done. `}
          {board.offBoard > 0 &&
            `${board.offBoard === 1 ? "1 status isn't" : `${board.offBoard} statuses aren't`} on the board; their items are in the Items list.`}
        </p>
      )}
      <BoardView board={board} view={view} />
    </Page>
  );
}
