"use client";

import { PanelLeftClose, PanelLeftOpen, X } from "lucide-react";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { SIDEBAR_COOKIE } from "./sidebar-state";

/**
 * A sidebar beside a screen (Phase 3, D8, D12). From 1024 px wide it sits on the left and can be
 * hidden, remembered in a cookie. Narrower, it opens as a drawer over the screen: Escape closes it
 * and focus returns to the button that opened it (D13).
 */
export function SidebarFrame({
  title,
  label,
  sidebar,
  children,
  startCollapsed,
}: {
  /** Shown on the drawer's button on narrow screens. */
  title: string;
  /** The sidebar's accessible name, such as "Administration". */
  label: string;
  sidebar: ReactNode;
  children: ReactNode;
  startCollapsed: boolean;
}) {
  const [collapsed, setCollapsed] = useState(startCollapsed);
  const [drawer, setDrawer] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const closer = useRef<HTMLButtonElement>(null);
  const pathname = usePathname();
  const [shownFor, setShownFor] = useState(pathname);
  if (shownFor !== pathname) {
    setShownFor(pathname);
    setDrawer(false);
  }

  useEffect(() => {
    if (!drawer) return;
    closer.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setDrawer(false);
        opener.current?.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [drawer]);

  function collapse(value: boolean) {
    setCollapsed(value);
    document.cookie = `${SIDEBAR_COOKIE}=${value ? "collapsed" : "open"}; path=/; max-age=31536000; samesite=lax`;
  }

  function closeDrawer() {
    setDrawer(false);
    opener.current?.focus();
  }

  return (
    <div className="flex">
      {drawer && (
        <div aria-hidden className="fixed inset-0 z-40 bg-black/40 lg:hidden" onClick={closeDrawer} />
      )}
      {/* Keeps the sidebar's color down the whole screen while the sidebar itself stays in view. */}
      {!collapsed && (
        <div
          aria-hidden
          className="pointer-events-none fixed inset-y-0 left-0 -z-10 hidden w-64 border-r border-line bg-sidebar lg:block"
        />
      )}
      <aside
        data-sidebar
        aria-label={label}
        className={`flex-col overflow-y-auto border-r border-line bg-sidebar ${
          drawer ? "fixed inset-y-0 left-0 z-50 flex w-72 max-w-[85vw] shadow-xl" : "hidden"
        } ${collapsed ? "lg:hidden" : "lg:sticky lg:top-14 lg:z-auto lg:flex lg:h-[calc(100vh-3.5rem)] lg:w-64 lg:shrink-0 lg:shadow-none"}`}
      >
        <div className="flex items-center justify-end gap-1 px-2 pt-2">
          <button
            ref={closer}
            type="button"
            onClick={closeDrawer}
            className="flex h-8 w-8 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-fg lg:hidden"
            aria-label={`Close ${label.toLowerCase()} menu`}
          >
            <X aria-hidden size={18} />
          </button>
          <button
            type="button"
            onClick={() => collapse(true)}
            className="hidden h-8 w-8 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-fg lg:flex"
            aria-label="Hide sidebar"
            title="Hide sidebar"
          >
            <PanelLeftClose aria-hidden size={18} />
          </button>
        </div>
        {sidebar}
      </aside>
      {collapsed && (
        <div
          data-sidebar
          className="sticky top-14 hidden h-[calc(100vh-3.5rem)] w-12 shrink-0 border-r border-line bg-sidebar pt-2 lg:flex lg:justify-center"
        >
          <button
            type="button"
            onClick={() => collapse(false)}
            className="flex h-8 w-8 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-fg"
            aria-label="Show sidebar"
            title="Show sidebar"
          >
            <PanelLeftOpen aria-hidden size={18} />
          </button>
        </div>
      )}
      <div className="min-w-0 flex-1">
        <div data-sidebar className="flex items-center border-b border-line px-3 py-1.5 lg:hidden">
          <button
            ref={opener}
            type="button"
            onClick={() => setDrawer(true)}
            aria-expanded={drawer}
            className="inline-flex min-h-9 items-center gap-2 rounded-md px-2 text-sm font-medium hover:bg-hover"
          >
            <PanelLeftOpen aria-hidden size={18} />
            <span className="truncate">{title}</span>
            <span className="sr-only">: open {label.toLowerCase()} menu</span>
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
