import { Plus } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";

import { BacklogView } from "@/components/backlog-view";
import { LinkButton } from "@/components/fields";
import { Page } from "@/components/signed-in-page";
import { requirePageAccount } from "@/http/current-actor";
import { loadBacklogPage, pageKey } from "@/http/page-data";
import { parseBacklogView } from "@/modules/sprints/sprint-rules";

export const metadata: Metadata = { title: "Backlog" };

/**
 * A Scrum project's backlog and sprints, or a Kanban project's backlog when its board uses one
 * (5.1, 5.6, Phase 8 D8, D17), for anyone who can browse the project. Rows and totals are only
 * items the reader can view (`README.md` 6). Kept current by the project's live stream (D18, D23).
 */
export default async function BacklogPage({
  params,
  searchParams,
}: {
  params: Promise<{ key: string }>;
  searchParams: Promise<{
    filter?: string | string[];
    q?: string | string[];
    rows?: string | string[];
    epic?: string | string[];
  }>;
}) {
  const { actor } = await requirePageAccount();
  const key = pageKey((await params).key);
  const view = parseBacklogView(await searchParams);
  const backlog = await loadBacklogPage(actor, key, view);
  const { project } = backlog;
  const mayAdminister = backlog.permissions.includes("project.administer");

  return (
    <Page
      title="Backlog"
      width="wide"
      sidebar={{
        project: { key: project.key, name: project.name, color: project.color, mayAdminister, board: true },
      }}
      actions={
        backlog.permissions.includes("items.create") && (
          <LinkButton kind="primary" href={`/projects/${project.key}/items/new`}>
            <Plus aria-hidden size={16} />
            Create item
          </LinkButton>
        )
      }
    >
      <p className="mb-4 text-sm text-muted">
        {backlog.kind === "scrum" ? (
          <>
            Rank the backlog, plan sprints and start them here. The{" "}
            <Link href={`/projects/${project.key}/board`} className="text-link">
              board
            </Link>{" "}
            shows the running sprint. Done items leave the backlog; find them in the{" "}
            <Link href={`/projects/${project.key}/items`} className="text-link">
              Items list
            </Link>
            .
          </>
        ) : (
          <>
            Items in the board&apos;s first column wait here, ranked, until they move onto the{" "}
            <Link href={`/projects/${project.key}/board`} className="text-link">
              board
            </Link>
            .
          </>
        )}
      </p>
      <BacklogView backlog={backlog} view={view} />
    </Page>
  );
}
