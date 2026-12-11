import { Archive, ArrowUpDown, CircleCheck, Link2, ScrollText, Bell, IdCard, Building2, FolderKanban, Gauge, ListPlus, Settings, Shapes, UserRound, Users, UsersRound, GitBranch } from "lucide-react";
import Link from "next/link";

import { COUNTED } from "@/modules/notifications/notification-rules";

import { AppearanceChoice } from "./appearance-choice";
import { Avatar } from "./avatar";
import { Logo } from "./logo";
import { Menu, MenuDivider, MenuHeading } from "./menu";
import { menuItemClass } from "./menu-styles";
import { adminPlacesFor } from "./nav-items";
import { QuickFind } from "./quick-find";
import { SignOutButton } from "./sign-out-button";

export type ShellAccount = {
  id: string;
  name: string;
  photo?: string | null;
  email: string | null;
  appearance: "system" | "light" | "dark";
  permissions: string[];
};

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

/**
 * The top bar on every signed-in screen (Phase 3, D7): the name mark, projects and SBUs (Phase 4) and
 * dashboards (Phase 16 D16), notifications with their unread count (Phase 13 D16), quick find (Phase 14 D24) and the person
 * menu.
 */
export function AppBar({ account, unread }: { account: ShellAccount; unread: number }) {
  const admin = adminPlacesFor(account.permissions);

  return (
    <header data-app-bar className="sticky top-0 z-30 border-b border-line bg-canvas">
      <div className="flex h-14 items-center gap-2 px-3 sm:px-4">
        {/* Named by the visible name, short on a phone, so the label matches what is seen (D13). */}
        <Link href="/" className="mr-1 flex min-w-0 rounded-md p-1">
          <Logo />
          <span className="sr-only"> home</span>
        </Link>
        <nav aria-label="Main" className="flex shrink-0 items-center gap-1">
          <Link
            href="/projects"
            className="inline-flex min-h-9 items-center gap-1.5 rounded-md px-2.5 text-sm font-medium hover:bg-hover"
          >
            <FolderKanban aria-hidden size={16} />
            <span className="sr-only sm:not-sr-only">Projects</span>
          </Link>
          <Link
            href="/sbus"
            className="inline-flex min-h-9 items-center gap-1.5 rounded-md px-2.5 text-sm font-medium hover:bg-hover"
          >
            <Building2 aria-hidden size={16} />
            <span className="sr-only sm:not-sr-only">SBUs</span>
          </Link>
          <Link
            href="/dashboards"
            className="inline-flex min-h-9 items-center gap-1.5 rounded-md px-2.5 text-sm font-medium hover:bg-hover"
          >
            <Gauge aria-hidden size={16} />
            <span className="sr-only sm:not-sr-only">Dashboards</span>
          </Link>
        </nav>
        <div className="ml-auto flex shrink-0 items-center gap-2">
          <QuickFind />
          <Link
            href="/notifications"
            className="relative inline-flex min-h-9 min-w-9 items-center justify-center rounded-md hover:bg-hover"
          >
            <Bell aria-hidden size={18} />
            <span className="sr-only">
              Notifications{unread > 0 ? `, ${unread >= COUNTED ? "more than 99" : unread} unread` : ""}
            </span>
            {unread > 0 && (
              <span
                aria-hidden
                className="absolute -top-0.5 -right-0.5 min-w-5 rounded-full bg-accent px-1 text-center text-xs leading-5 font-semibold text-on-accent"
              >
                {unread >= COUNTED ? "99+" : unread}
              </span>
            )}
          </Link>
          <Menu
            label={`Your account, ${account.name}`}
            buttonClassName="flex min-h-9 min-w-9 items-center justify-center rounded-full p-0.5 hover:bg-hover"
            button={<Avatar name={account.name} size={32} photo={account.photo} />}
          >
            <div className="flex items-center gap-3 px-3 py-2">
              <Avatar name={account.name} size={36} photo={account.photo} />
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold">{account.name}</p>
                {account.email && <p className="truncate text-xs text-muted">{account.email}</p>}
              </div>
            </div>
            <MenuDivider />
            <Link href="/account" className={menuItemClass}>
              <UserRound aria-hidden size={16} />
              My account
            </Link>
            <Link href={`/people/${account.id}`} className={menuItemClass}>
              <IdCard aria-hidden size={16} />
              My profile
            </Link>
            <MenuDivider />
            <MenuHeading>Appearance</MenuHeading>
            <AppearanceChoice current={account.appearance} />
            {admin.length > 0 && (
              <>
                <MenuDivider />
                <MenuHeading>Administration</MenuHeading>
                {admin.map((place) => {
                  const Icon = ICONS[place.href];
                  return (
                    <Link key={place.href} href={place.href} className={menuItemClass}>
                      <Icon aria-hidden size={16} />
                      {place.label}
                    </Link>
                  );
                })}
              </>
            )}
            <MenuDivider />
            <SignOutButton className={menuItemClass} />
          </Menu>
        </div>
      </div>
    </header>
  );
}
