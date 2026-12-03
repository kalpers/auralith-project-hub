"use client";

import { GitBranch, LayoutDashboard, ListTodo, Settings } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

/** A project's screens, with the current one marked (Phase 4, Phase 5, Phase 6). */
export function ProjectSidebar({
  projectKey,
  header,
  mayAdminister,
}: {
  projectKey: string;
  header: ReactNode;
  mayAdminister: boolean;
}) {
  const pathname = usePathname();
  const base = `/projects/${projectKey}`;
  const places = [
    { href: base, label: "Summary", Icon: LayoutDashboard, current: pathname === base },
    {
      href: `${base}/items`,
      label: "Items",
      Icon: ListTodo,
      current: pathname.startsWith(`${base}/items`) || pathname.startsWith(`/items/${projectKey}-`),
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
