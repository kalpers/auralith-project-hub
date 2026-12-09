import { ShieldAlert } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";

import { dismissNoticeAction } from "@/app/account/actions";
import { ActionForm } from "@/components/action-form";
import { AutoRefresh } from "@/components/auto-refresh";
import { DateText } from "@/components/dates";
import { Empty, List, Notice, Section } from "@/components/fields";
import { ItemRows } from "@/components/home-item-list";
import { LocalTime } from "@/components/local-time";
import { ProjectAvatar } from "@/components/project-avatar";
import { RefreshButton } from "@/components/search/refresh-button";
import { Page } from "@/components/signed-in-page";
import { requirePageAccount } from "@/http/current-actor";
import { loadHomePage } from "@/http/page-data";
import { noticeText } from "@/modules/auth/account-emails";
import type { HomeList } from "@/modules/home/home";

export const metadata: Metadata = { title: "Home" };

function Total({ list }: { list: HomeList }) {
  return (
    <p className="mt-2 text-sm text-muted">
      {list.total} you can view.{" "}
      <Link href={list.href} className="text-link">
        Open in search
      </Link>
    </p>
  );
}

/**
 * Home, "Your work" (15.1, Phase 17 D1 to D8): notices, then what is assigned to, reported by and
 * watched by the person, what they opened lately and their projects. Every list shows only what
 * they can view now. It has no live stream: Refresh, and every 5 minutes while the tab is visible.
 */
export default async function HomePage() {
  const { actor, account } = await requirePageAccount();
  const home = await loadHomePage(actor);

  return (
    <Page title={`Welcome, ${account.name}`} width="wide" actions={<RefreshButton />}>
      <AutoRefresh seconds={300} whileVisible />
      <p className="text-sm text-muted" data-testid="home-updated">
        Updated <LocalTime value={home.generatedAt.toISOString()} />. Each list shows only items you can view.{" "}
        <Link href="/dashboards" className="text-link">
          My dashboards
        </Link>
      </p>
      {account.notices.length > 0 && (
        <Section title="Security notices">
          {account.notices.map((notice) => (
            <Notice key={notice.id} kind="warning">
              <div className="flex flex-wrap items-start justify-between gap-x-4">
                <p className="flex items-start gap-2">
                  <ShieldAlert aria-hidden size={18} className="mt-0.5 shrink-0 text-warning" />
                  <span>
                    <DateText value={notice.createdAt} />: {noticeText(notice.kind)}
                  </span>
                </p>
                <ActionForm action={dismissNoticeAction} submit="Dismiss">
                  <input type="hidden" name="noticeId" value={notice.id} />
                </ActionForm>
              </div>
            </Notice>
          ))}
        </Section>
      )}
      <Section title="Assigned to me">
        <ItemRows label="Assigned to me" rows={home.assigned.rows} empty="Nothing unresolved is assigned to you." />
        <Total list={home.assigned} />
      </Section>
      <Section title="Reported by me">
        <ItemRows label="Reported by me" rows={home.reported.rows} empty="You haven't reported anything you can still view." />
        <Total list={home.reported} />
      </Section>
      <Section title="Watched">
        <ItemRows label="Watched" rows={home.watched.rows} empty="You aren't watching any item." />
        <Total list={home.watched} />
      </Section>
      <Section title="Recently viewed">
        <ItemRows label="Recently viewed" rows={home.recent} empty="Items you open appear here." />
      </Section>
      <Section title="My projects">
        {home.projects.length === 0 ? (
          <Empty>{"You can't browse any project yet."}</Empty>
        ) : (
          <List label="My projects">
            {home.projects.map((project) => (
              <li key={project.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <ProjectAvatar projectKey={project.key} color={project.color} />
                <div className="min-w-0 flex-1">
                  <Link href={`/projects/${project.key}`} className="text-link font-medium">
                    {project.name}
                  </Link>
                  <p className="text-sm text-muted">{project.key}</p>
                </div>
                <div className="flex gap-4 text-sm">
                  {project.hasBoard && (
                    <Link href={`/projects/${project.key}/board`} className="text-link">
                      Board
                    </Link>
                  )}
                  {project.hasBacklog && (
                    <Link href={`/projects/${project.key}/backlog`} className="text-link">
                      Backlog
                    </Link>
                  )}
                </div>
              </li>
            ))}
          </List>
        )}
        <p className="mt-2 text-sm">
          <Link href="/projects" className="text-link">
            All projects
          </Link>
        </p>
      </Section>
    </Page>
  );
}
