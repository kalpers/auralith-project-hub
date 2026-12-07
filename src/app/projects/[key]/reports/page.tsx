import type { Metadata } from "next";
import Link from "next/link";

import { List } from "@/components/fields";
import { Page } from "@/components/signed-in-page";
import { requirePageAccount } from "@/http/current-actor";
import { loadReportsPage, pageKey } from "@/http/page-data";

import { REPORT_TEXT } from "./report-text";

export const metadata: Metadata = { title: "Reports" };

/**
 * A project's reports (14.1, Phase 16 D5): all six for Scrum projects, the three without sprints
 * for Kanban and Basic. Each counts only the items the reader can see (14.4).
 */
export default async function ReportsPage({ params }: { params: Promise<{ key: string }> }) {
  const { actor } = await requirePageAccount();
  const { project, kinds } = await loadReportsPage(actor, pageKey((await params).key));

  return (
    <Page
      title="Reports"
      width="wide"
      sidebar={{
        project: {
          key: project.key,
          name: project.name,
          color: project.color,
          mayAdminister: project.mayAdminister,
          board: project.template !== "basic",
        },
      }}
    >
      <p className="text-sm text-muted">
        Reports are worked out from each item&apos;s history when you open them. They count only the items you can
        see, so two people may see different numbers.
      </p>
      <div className="mt-6">
        <List label="Reports">
          {kinds.map((kind) => (
            <li key={kind} className="px-3 py-3">
              <Link href={`/projects/${project.key}/reports/${kind}`} className="font-medium text-link">
                {REPORT_TEXT[kind].title}
              </Link>
              <p className="text-sm text-muted">{REPORT_TEXT[kind].summary}</p>
            </li>
          ))}
        </List>
      </div>
    </Page>
  );
}
