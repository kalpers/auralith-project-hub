import { cookies } from "next/headers";
import type { ReactNode } from "react";

import { requirePageAccount } from "@/http/current-actor";

import { AdminSidebar } from "./admin-sidebar";
import { AppBar } from "./app-bar";
import { adminPlacesFor } from "./nav-items";
import { SidebarFrame } from "./sidebar-frame";
import { SIDEBAR_COOKIE } from "./sidebar-state";

const WIDTHS = {
  /** Forms and text: a readable line length. */
  normal: "max-w-3xl",
  wide: "max-w-6xl",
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
}: {
  title: string;
  children: ReactNode;
  sidebar?: "admin";
  /** Above the title, such as a link back. */
  before?: ReactNode;
  /** Beside the title. */
  actions?: ReactNode;
  width?: keyof typeof WIDTHS;
}) {
  const { account } = await requirePageAccount();
  const content = (
    <main id="main" tabIndex={-1} className="px-4 py-6 outline-none sm:px-6 lg:px-10 lg:py-8">
      <div className={`mx-auto ${WIDTHS[width]}`}>
        {before}
        <div className="mb-6 flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
          <h1 className="min-w-0 text-2xl leading-tight font-bold tracking-tight break-words sm:text-[1.75rem]">
            {title}
          </h1>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </div>
        {children}
      </div>
    </main>
  );
  const places = sidebar === "admin" ? adminPlacesFor(account.permissions) : [];

  return (
    <>
      <AppBar account={account} />
      {places.length > 0 ? (
        <SidebarFrame
          title="Administration"
          label="Administration"
          startCollapsed={(await cookies()).get(SIDEBAR_COOKIE)?.value === "collapsed"}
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
