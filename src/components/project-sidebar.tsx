"use client";

import {
  Blocks,
  CalendarRange,
  ChartColumn,
  Columns3,
  GitBranch,
  LayoutDashboard,
  ListOrdered,
  ListTodo,
  Package,
  Settings,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

/** A project's screens, with the current one marked (Phase 4 to Phase 9, Phase 15 D18). */
export function ProjectSidebar({
  projectKey,
  header,
  mayAdminister,
  hasBoard,
  hasBacklog,
  hasTimeline,
}: {
  projectKey: string;
  header: ReactNode;
  mayAdminister: boolean;
  hasBoard: boolean;
  /** Scrum projects, and Kanban projects using a backlog (Phase 8 D19). */
  hasBacklog: boolean;
  /** Projects using an epic type (Phase 9 D13). */
  hasTimeline: boolean;
}) {
  const pathname = usePathname();
  const base = `/projects/${projectKey}`;
  const places = [
    { href: base, label: "Summary", Icon: LayoutDashboard, current: pathname === base },
    ...(hasBacklog
      ? [
          {
            href: `${base}/backlog`,
            label: "Backlog",
            Icon: ListOrdered,
            current: pathname.startsWith(`${base}/backlog`),
          },
        ]
      : []),
    ...(hasBoard
      ? [
          {
            href: `${base}/board`,
            label: "Board",
            Icon: Columns3,
            current: pathname.startsWith(`${base}/board`),
          },
        ]
      : []),
    ...(hasTimeline
      ? [
          {
            href: `${base}/timeline`,
            label: "Timeline",
            Icon: CalendarRange,
            current: pathname.startsWith(`${base}/timeline`),
          },
        ]
      : []),
    {
      href: `${base}/items`,
      label: "Items",
      Icon: ListTodo,
      current: pathname.startsWith(`${base}/items`) || pathname.startsWith(`/items/${projectKey}-`),
    },
    {
      href: `${base}/releases`,
      label: "Releases",
      Icon: Package,
      current: pathname.startsWith(`${base}/releases`),
    },
    {
      href: `${base}/components`,
      label: "Components",
      Icon: Blocks,
      current: pathname.startsWith(`${base}/components`),
    },
    {
      href: `${base}/reports`,
      label: "Reports",
      Icon: ChartColumn,
      current: pathname.startsWith(`${base}/reports`),
    },
    {
      href: `${base}/workflow`,
      label: "Workflow",
      Icon: GitBranch,
      current: pathname.startsWith(`${base}/workflow`),
    },
    ...(mayAdminister
      ? [
          {
            href: `${base}/settings`,
            label: "Settings",
            Icon: Settings,
            current: pathname.startsWith(`${base}/settings`),
          },
        ]
      : []),
  ];

  return (
    <nav aria-label="Project" className="px-3 pt-1 pb-4">
      <div className="px-2 pb-3">{header}</div>
      <ul className="space-y-0.5">
        {places.map(({ href, label, Icon, current }) => (
          <li key={href}>
            <Link
              href={href}
              aria-current={current ? "page" : undefined}
              className={`flex min-h-9 items-center gap-2 rounded-md px-2 py-1.5 text-sm ${
                current ? "bg-accent-soft font-semibold text-accent" : "text-fg hover:bg-hover"
              }`}
            >
              <Icon aria-hidden size={16} />
              {label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
