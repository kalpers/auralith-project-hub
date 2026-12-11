import Link from "next/link";

import { Badge } from "./fields";

const TABS = [
  { path: "", label: "Details and access" },
  { path: "/item-types", label: "Item types" },
  { path: "/fields", label: "Fields" },
  { path: "/board", label: "Board" },
  { path: "/restricted", label: "Restricted items" },
  { path: "/lifecycle", label: "Archive and key" },
  { path: "/development", label: "GitHub" },
  { path: "/requests", label: "Requests" },
] as const;

export type SettingsTab = (typeof TABS)[number]["path"];

/** The parts of a project's settings (Phase 5 screens, and the board's from Phase 7). */
export function SettingsTabs({
  projectKey,
  current,
  openRequests,
  board,
}: {
  projectKey: string;
  current: SettingsTab;
  openRequests: number;
  /** Scrum and Kanban projects have a board to set up (Phase 7 D2). */
  board: boolean;
}) {
  return (
    <nav aria-label="Settings" className="mb-6 border-b border-line">
      <ul className="flex flex-wrap gap-x-1">
        {TABS.filter((tab) => board || tab.path !== "/board").map((tab) => {
          const active = tab.path === current;
          return (
            <li key={tab.path}>
              <Link
                href={`/projects/${projectKey}/settings${tab.path}`}
                aria-current={active ? "page" : undefined}
                className={`-mb-px inline-flex min-h-10 items-center gap-1.5 border-b-2 px-3 text-sm ${
                  active
                    ? "border-accent font-semibold text-accent"
                    : "border-transparent text-fg hover:bg-hover"
                }`}
              >
                {tab.label}
                {tab.path === "/requests" && openRequests > 0 && (
                  <Badge kind="accent">
                    {openRequests}
                    <span className="sr-only"> open</span>
                  </Badge>
                )}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
