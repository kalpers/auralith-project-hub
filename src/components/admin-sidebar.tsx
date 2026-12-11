"use client";

import { Archive, ArrowUpDown, CircleCheck, Link2, ScrollText, Building2, ListPlus, Settings, Shapes, Users, UsersRound, GitBranch } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";

const ICONS = {
  "/admin/users": Users,
  "/sbus": Building2,
  "/admin/groups": UsersRound,
  "/admin/item-types": Shapes,
  "/admin/fields": ListPlus,
  "/admin/priorities": ArrowUpDown,
  "/admin/resolutions": CircleCheck,
  "/admin/link-types": Link2,
  "/admin/audit": ScrollText,
  "/admin/archived-projects": Archive,
  "/admin/github": GitBranch,
  "/admin/settings": Settings,
};

/** The administration screens, with the current one marked (Phase 3, D8). */
export function AdminSidebar({
  places,
}: {
  places: { href: keyof typeof ICONS; label: string }[];
}) {
  const pathname = usePathname();
  return (
    <nav aria-label="Administration" className="px-3 pt-1 pb-4">
      <p className="px-2 pb-2 text-xs font-semibold tracking-wide text-muted uppercase">
        Administration
      </p>
      <ul className="space-y-0.5">
        {places.map(({ href, label }) => {
          const Icon = ICONS[href];
          const current = pathname === href || pathname.startsWith(`${href}/`);
          return (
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
          );
        })}
      </ul>
    </nav>
  );
}
