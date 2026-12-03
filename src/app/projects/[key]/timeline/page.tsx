import { Plus } from "lucide-react";
import type { Metadata } from "next";

import { LinkButton, Notice } from "@/components/fields";
import { Page } from "@/components/signed-in-page";
import { TimelineView } from "@/components/timeline-view";
import { requirePageAccount } from "@/http/current-actor";
import { loadTimelinePage, pageKey } from "@/http/page-data";
import { MAX_TIMELINE_EPICS, parseTimelineView } from "@/modules/work-items/timeline-rules";

export const metadata: Metadata = { title: "Timeline" };

/**
 * A project's epics on a timeline (6.3, 6.4, Phase 9 D13 to D17), for anyone who can browse the
 * project: only epics and children the reader can view. Kept current by the project's live stream,
 * one row at a time (D21).
 */
export default async function TimelinePage({
  params,
  searchParams,
}: {
  params: Promise<{ key: string }>;
  searchParams: Promise<{ zoom?: string | string[]; open?: string | string[]; done?: string | string[] }>;
}) {
  const { actor } = await requirePageAccount();
  const key = pageKey((await params).key);
  const view = parseTimelineView(await searchParams);
  const timeline = await loadTimelinePage(actor, key, view);
  const { project } = timeline;

  return (
    <Page
      title="Timeline"
      width="full"
      sidebar={{
        project: {
          key: project.key,
          name: project.name,
          color: project.color,
          mayAdminister: timeline.mayAdminister,
          board: project.template !== "basic",
        },
      }}
      actions={
        timeline.mayCreate && (
          <LinkButton kind="primary" href={`/projects/${project.key}/items/new`}>
            <Plus aria-hidden size={16} />
            Create item
          </LinkButton>
        )
      }
    >
      {timeline.more && (
        <Notice kind="info">
          The timeline shows the first {MAX_TIMELINE_EPICS} epics by rank.
        </Notice>
      )}
      <TimelineView timeline={timeline} view={view} today={new Date().toISOString().slice(0, 10)} />
    </Page>
  );
}
