import type { Metadata } from "next";
import Link from "next/link";

import { markAllReadAction, markReadAction, openNotificationAction } from "@/app/notifications/actions";
import { ActionForm } from "@/components/action-form";
import { DateText } from "@/components/dates";
import { Empty, LinkButton, List } from "@/components/fields";
import { Page } from "@/components/signed-in-page";
import { requirePageAccount } from "@/http/current-actor";
import { loadNotificationsPage, pageText } from "@/http/page-data";

export const metadata: Metadata = { title: "Notifications" };

const TABS = [
  { show: "unread", label: "Unread" },
  { show: "all", label: "All" },
] as const;

/**
 * A person's notices (11.3, Phase 13 D16, D18): only their own, and only those about what they can
 * see now. Opening one or marking it read is a POST.
 */
export default async function NotificationsPage({
  searchParams,
}: {
  searchParams: Promise<{ show?: string | string[]; before?: string | string[] }>;
}) {
  const { actor } = await requirePageAccount();
  const query = await searchParams;
  const show = pageText(query.show) === "all" ? "all" : "unread";
  const before = pageText(query.before) || undefined;
  const { notifications, before: next } = await loadNotificationsPage(actor, show === "unread", before);

  return (
    <Page
      title="Notifications"
      actions={
        <>
          <ActionForm action={markAllReadAction} submit="Mark all read" kind="secondary" />
          <LinkButton href="/account/notifications" kind="quiet">
            Notification settings
          </LinkButton>
        </>
      }
    >
      <nav aria-label="Which notifications" className="mb-4 border-b border-line">
        <ul className="flex gap-x-1">
          {TABS.map((tab) => {
            const active = tab.show === show;
            return (
              <li key={tab.show}>
                <Link
                  href={tab.show === "unread" ? "/notifications" : "/notifications?show=all"}
                  aria-current={active ? "page" : undefined}
                  className={`-mb-px inline-flex min-h-10 items-center border-b-2 px-3 text-sm ${
                    active ? "border-accent font-semibold text-accent" : "border-transparent text-fg hover:bg-hover"
                  }`}
                >
                  {tab.label}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>

      {notifications.length === 0 ? (
        <Empty>{show === "unread" ? "No unread notifications." : "No notifications in the last 90 days."}</Empty>
      ) : (
        <List label={show === "unread" ? "Unread notifications" : "All notifications"}>
          {notifications.map((notice) => (
            <li key={notice.id} className="flex flex-wrap items-start gap-x-3 px-3 py-2">
              <form action={openNotificationAction} className="min-w-0 flex-1">
                <input type="hidden" name="notificationId" value={notice.id} />
                <button type="submit" className="block w-full cursor-pointer rounded-md p-1 text-left hover:bg-hover">
                  <span className={`block break-words ${notice.read ? "" : "font-semibold"}`}>
                    {!notice.read && <span className="sr-only">Unread: </span>}
                    {notice.text}
                  </span>
                  {notice.excerpt && (
                    <span className="mt-0.5 block text-sm break-words text-muted">&ldquo;{notice.excerpt}&rdquo;</span>
                  )}
                  <span className="mt-0.5 block text-xs text-muted">
                    <DateText value={notice.updatedAt} time />
                  </span>
                </button>
              </form>
              {!notice.read && (
                <ActionForm action={markReadAction} submit="Mark read" kind="quiet">
                  <input type="hidden" name="notificationId" value={notice.id} />
                </ActionForm>
              )}
            </li>
          ))}
        </List>
      )}
      {next && (
        <p className="mt-4">
          <LinkButton href={`/notifications?${new URLSearchParams({ ...(show === "all" && { show }), before: next })}`}>
            Show more
          </LinkButton>
        </p>
      )}
    </Page>
  );
}
