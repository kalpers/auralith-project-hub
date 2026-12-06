"use client";

import { useId, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";

import type { CommentListing, ShownThread } from "@/modules/comments/comments";
import type { ShownWorkLog } from "@/modules/time-tracking/work-logs";

import { CommentThread, ItemComments, type CommentContext } from "./comments/item-comments";
import type { ImageUploads } from "./editor/rich-text-editor";
import { buttonClass, Empty } from "./fields";
import { HistoryRow, ItemHistory, type HistoryEntry } from "./item-history";
import { WorkLogList, WorkLogRow } from "./time-tracking";

const TABS = [
  { id: "all", label: "All" },
  { id: "comments", label: "Comments" },
  { id: "history", label: "History" },
  { id: "work-log", label: "Work log" },
] as const;
type Tab = (typeof TABS)[number]["id"];

/** Where the browser keeps the chosen tab (D10). */
const TAB_KEY = "auralith-projects:activity-tab";
const ALL_PAGE = 50;

const isTab = (value: string | null): value is Tab => TABS.some((candidate) => candidate.id === value);
const subscribe = (changed: () => void) => {
  window.addEventListener("storage", changed);
  return () => window.removeEventListener("storage", changed);
};

type Entry =
  | { kind: "comment"; at: number; id: string; thread: ShownThread }
  | { kind: "history"; at: number; id: string; entry: HistoryEntry }
  | { kind: "work-log"; at: number; id: string; log: ShownWorkLog };

/**
 * An item's activity (9.4, Phase 12 D10): comments, history and work logs, together or separately.
 * Comments is the default tab; the choice stays in this browser. All merges them by time, newest
 * first, 50 at a time.
 */
export function ItemActivity({
  itemId,
  projectId,
  comments,
  history,
  workLogs,
  uploads,
  showMoreHref,
}: {
  itemId: string;
  projectId: string;
  comments: CommentListing;
  history: HistoryEntry[];
  workLogs: ShownWorkLog[];
  uploads?: ImageUploads;
  /** The address that shows more threads, with COUNT for how many. */
  showMoreHref: string;
}) {
  // The tab this browser chose last, once the page is in the browser; Comments until then.
  const saved = useSyncExternalStore(subscribe, () => window.localStorage.getItem(TAB_KEY), () => null);
  const [chosen, setTab] = useState<Tab | null>(null);
  const tab: Tab = chosen ?? (isTab(saved) ? saved : "comments");
  const [shown, setShown] = useState(ALL_PAGE);
  const tabRefs = useRef<Record<Tab, HTMLButtonElement | null>>({ all: null, comments: null, history: null, "work-log": null });
  const baseId = useId();

  const choose = (next: Tab, focus = false) => {
    setTab(next);
    window.localStorage.setItem(TAB_KEY, next);
    if (focus) tabRefs.current[next]?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const index = TABS.findIndex((candidate) => candidate.id === tab);
    const moves: Record<string, number> = {
      ArrowRight: (index + 1) % TABS.length,
      ArrowLeft: (index - 1 + TABS.length) % TABS.length,
      Home: 0,
      End: TABS.length - 1,
    };
    if (event.key in moves) {
      event.preventDefault();
      choose(TABS[moves[event.key]].id, true);
    }
  };

  const context: CommentContext = {
    itemId,
    projectId,
    names: comments.mentionNames,
    uploads,
    mayComment: comments.mayComment,
  };

  const entries: Entry[] = [
    ...comments.threads.map((thread) => ({
      kind: "comment" as const,
      at: new Date(thread.createdAt).getTime(),
      id: `c-${thread.id}`,
      thread,
    })),
    ...history.map((entry) => ({
      kind: "history" as const,
      at: new Date(entry.occurredAt).getTime(),
      id: `h-${entry.id}`,
      entry,
    })),
    ...workLogs.map((log) => ({
      kind: "work-log" as const,
      at: new Date(log.createdAt).getTime(),
      id: `w-${log.id}`,
      log,
    })),
  ].sort((a, b) => b.at - a.at || (a.id < b.id ? 1 : -1));

  return (
    <section aria-labelledby={`${baseId}-heading`} className="mt-10">
      <h2 id={`${baseId}-heading`} className="mb-3 text-lg font-semibold">
        Activity
      </h2>
      <div role="tablist" aria-label="Activity" className="mb-4 flex flex-wrap gap-x-1 border-b border-line">
        {TABS.map((candidate) => {
          const active = candidate.id === tab;
          return (
            <button
              key={candidate.id}
              ref={(element) => {
                tabRefs.current[candidate.id] = element;
              }}
              type="button"
              role="tab"
              id={`${baseId}-${candidate.id}-tab`}
              aria-selected={active}
              aria-controls={`${baseId}-panel`}
              tabIndex={active ? 0 : -1}
              onClick={() => choose(candidate.id)}
              onKeyDown={onKeyDown}
              className={`-mb-px inline-flex min-h-10 items-center border-b-2 px-3 text-sm ${
                active ? "border-accent font-semibold text-fg" : "border-transparent text-muted hover:text-fg"
              }`}
            >
              {candidate.label}
            </button>
          );
        })}
      </div>
      <div role="tabpanel" id={`${baseId}-panel`} aria-labelledby={`${baseId}-${tab}-tab`}>
        {tab === "comments" && (
          <ItemComments
            itemId={itemId}
            projectId={projectId}
            listing={comments}
            uploads={uploads}
            showMoreHref={showMoreHref}
          />
        )}
        {tab === "history" && <ItemHistory entries={history} />}
        {tab === "work-log" && <WorkLogList logs={workLogs} />}
        {tab === "all" &&
          (entries.length === 0 ? (
            <Empty>Nothing has happened here yet.</Empty>
          ) : (
            <>
              <ul aria-label="All activity" className="divide-y divide-line rounded-md border border-line">
                {entries.slice(0, shown).map((entry) =>
                  entry.kind === "comment" ? (
                    <CommentThread key={entry.id} context={context} thread={entry.thread} />
                  ) : entry.kind === "history" ? (
                    <li key={entry.id} className="px-3 py-2 text-sm">
                      <HistoryRow entry={entry.entry} />
                    </li>
                  ) : (
                    <li key={entry.id} className="px-3">
                      <WorkLogRow log={entry.log} />
                    </li>
                  ),
                )}
              </ul>
              {entries.length > shown && (
                <button type="button" onClick={() => setShown(shown + ALL_PAGE)} className={buttonClass("secondary", "mt-2")}>
                  Show more
                </button>
              )}
              {entries.length <= shown && comments.total > comments.threads.length && (
                <p className="mt-2 text-sm">
                  Older comments are on the Comments tab.
                </p>
              )}
            </>
          ))}
      </div>
    </section>
  );
}
