import { cookies } from "next/headers";
import type { ReactNode } from "react";

import { requirePageAccount } from "@/http/current-actor";
import { loadProjectHasBacklog, loadProjectHasTimeline, loadUnreadCount } from "@/http/page-data";
import type { ProjectColor } from "@/modules/permissions/project-permissions";

import { AdminSidebar } from "./admin-sidebar";
import { AppBar } from "./app-bar";
import { adminPlacesFor } from "./nav-items";
import { ProjectAvatar } from "./project-avatar";
import { ProjectSidebar } from "./project-sidebar";
import { SidebarFrame } from "./sidebar-frame";
import { SIDEBAR_COOKIE } from "./sidebar-state";

/** What a project's screens show in the project sidebar. */
export type ProjectHeader = {
  key: string;
  name: string;
  color: ProjectColor;
  mayAdminister: boolean;
  /** Scrum and Kanban projects have a board (1.3, Phase 7 D2). */
  board: boolean;
};

const WIDTHS = {
  /** Forms and text: a readable line length. */
  normal: "max-w-3xl",
  wide: "max-w-6xl",
  /** Boards: as wide as the window, scrolling sideways inside. */
  full: "max-w-none",
};

/**
 * A screen for signed-in people (Phase 3, D7, D8): the top bar, and on administration screens the
 * administration sidebar. Each screen still checks its own access; this only lays it out.
 */
export async function Page({
  title,
  children,
  sidebar,
  before,
  actions,
  width = "normal",
  heading,
}: {
  title: string;
  /** Replaces the plain heading, such as one edited in place. It must hold the screen's h1. */
  heading?: ReactNode;
  children: ReactNode;
  sidebar?: "admin" | { project: ProjectHeader };
  /** Above the title, such as a link back. */
  before?: ReactNode;
  /** Beside the title. */
  actions?: ReactNode;
  width?: keyof typeof WIDTHS;
}) {
  const { actor, account } = await requirePageAccount();
  const unread = await loadUnreadCount(actor);
  const content = (
    <main id="main" tabIndex={-1} className="px-4 py-6 outline-none sm:px-6 lg:px-10 lg:py-8">
      <div className={`mx-auto ${WIDTHS[width]}`}>
        {before}
        <div className="mb-6 flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
          {heading ?? (
            <h1 className="min-w-0 text-2xl leading-tight font-bold tracking-tight break-words sm:text-[1.75rem]">
              {title}
            </h1>
          )}
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </div>
        {children}
      </div>
    </main>
  );
  const places = sidebar === "admin" ? adminPlacesFor(account.permissions) : [];
  const startCollapsed = (await cookies()).get(SIDEBAR_COOKIE)?.value === "collapsed";

  if (sidebar && sidebar !== "admin") {
    const { project } = sidebar;
    const [hasBacklog, hasTimeline] = await Promise.all([
      loadProjectHasBacklog(actor, project.key),
      loadProjectHasTimeline(actor, project.key),
    ]);
    return (
      <>
        <AppBar account={account} unread={unread} />
        <SidebarFrame
          title={project.name}
          label="Project"
          startCollapsed={startCollapsed}
          sidebar={
            <ProjectSidebar
              projectKey={project.key}
              mayAdminister={project.mayAdminister}
              hasBoard={project.board}
              hasBacklog={hasBacklog}
              hasTimeline={hasTimeline}
              header={
                <div className="flex items-center gap-2">
                  <ProjectAvatar projectKey={project.key} color={project.color} size={28} />
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold">{project.name}</p>
                    <p className="text-xs text-muted">{project.key}</p>
                  </div>
                </div>
              }
            />
          }
        >
          {content}
        </SidebarFrame>
      </>
    );
  }

  return (
    <>
      <AppBar account={account} unread={unread} />
      {places.length > 0 ? (
        <SidebarFrame
          title="Administration"
          label="Administration"
          startCollapsed={startCollapsed}
          sidebar={<AdminSidebar places={places.map(({ href, label }) => ({ href, label }))} />}
        >
          {content}
        </SidebarFrame>
      ) : (
        content
      )}
    </>
  );
}
