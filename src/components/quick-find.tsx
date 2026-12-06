"use client";

import { FileText, Filter, FolderKanban, Search, SquareKanban } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";

import { quickFindCall } from "@/app/search/actions";
import { quote } from "@/modules/filters/filter-language";

type Found = {
  exact: { key: string; summary: string } | null;
  items: { key: string; summary: string }[];
  projects: { key: string; name: string; board: boolean }[];
  filters: { id: string; name: string }[];
};

type Choice = { id: string; href: string; icon: ReactNode; label: string; detail?: string };

const NONE: Found = { exact: null, items: [], projects: [], filters: [] };

function choicesFor(found: Found, query: string): Choice[] {
  const choices: Choice[] = [];
  const item = (row: { key: string; summary: string }) => ({
    id: `item-${row.key}`,
    href: `/items/${row.key}`,
    icon: <FileText aria-hidden size={16} />,
    label: row.key,
    detail: row.summary,
  });
  if (found.exact) choices.push(item(found.exact));
  choices.push(...found.items.map(item));
  for (const project of found.projects) {
    choices.push({ id: `project-${project.key}`, href: `/projects/${project.key}`, icon: <FolderKanban aria-hidden size={16} />, label: project.name, detail: project.key });
    if (project.board) {
      choices.push({ id: `board-${project.key}`, href: `/projects/${project.key}/board`, icon: <SquareKanban aria-hidden size={16} />, label: `${project.name} board` });
    }
  }
  choices.push(
    ...found.filters.map((filter) => ({ id: `filter-${filter.id}`, href: `/search?filter=${filter.id}`, icon: <Filter aria-hidden size={16} />, label: filter.name, detail: "Saved filter" })),
  );
  if (query.trim()) {
    choices.push({
      id: "search",
      href: `/search?q=${encodeURIComponent(`text ~ ${quote(query.trim(), true)}`)}`,
      icon: <Search aria-hidden size={16} />,
      label: `Search for "${query.trim()}"`,
    });
  }
  return choices;
}

/**
 * Quick find (8.7, Phase 14 D24): the app bar's search box, or Ctrl+K (Cmd+K on a Mac), opens a
 * dialog. A key the reader can view opens that item; otherwise items by summary words, projects,
 * boards and saved filters, then "Search for ...". Works by keyboard alone; the count is announced.
 */
export function QuickFind() {
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<Found>(NONE);
  const [active, setActive] = useState(0);
  const ids = useId();
  const choices = choicesFor(query.trim() ? found : NONE, query);

  const open = () => {
    dialog.current?.showModal();
    input.current?.select();
  };
  const close = () => dialog.current?.close();
  const go = (choice: Choice | undefined) => {
    if (!choice) return;
    close();
    router.push(choice.href);
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        open();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    const text = query.trim();
    if (!text) return;
    let current = true;
    const timer = setTimeout(async () => {
      const result = await quickFindCall(text);
      if (current && result.ok) {
        setFound(result.value);
        setActive(0);
      }
    }, 200);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [query]);

  return (
    <>
      <button
        type="button"
        onClick={open}
        aria-keyshortcuts="Control+K Meta+K"
        className="inline-flex min-h-9 items-center gap-2 rounded-md border border-control px-2.5 text-sm text-muted hover:bg-hover sm:min-w-48"
      >
        <Search aria-hidden size={16} />
        <span className="sr-only sm:not-sr-only">Search</span>
        <kbd aria-hidden className="ml-auto hidden rounded border border-line px-1 text-xs sm:inline">
          Ctrl K
        </kbd>
      </button>
      <dialog
        ref={dialog}
        aria-label="Quick find"
        onClose={() => setQuery("")}
        onClick={(event) => {
          if (event.target === dialog.current) close();
        }}
        className="mx-auto mt-[10vh] w-[36rem] max-w-[calc(100vw-2rem)] rounded-lg border border-line bg-raised p-0 text-fg shadow-xl backdrop:bg-black/40"
      >
        <div className="flex items-center gap-2 border-b border-line px-3">
          <Search aria-hidden size={18} className="text-muted" />
          <input
            ref={input}
            role="combobox"
            aria-expanded={choices.length > 0}
            aria-controls={`${ids}-list`}
            aria-activedescendant={choices[active] ? `${ids}-${choices[active].id}` : undefined}
            aria-autocomplete="list"
            aria-label="Find items, projects and filters"
            placeholder="Find items, projects and filters"
            value={query}
            maxLength={200}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setActive((at) => Math.min(at + 1, choices.length - 1));
              } else if (event.key === "ArrowUp") {
                event.preventDefault();
                setActive((at) => Math.max(at - 1, 0));
              } else if (event.key === "Enter") {
                event.preventDefault();
                go(choices[active]);
              }
            }}
            className="min-h-12 flex-1 bg-transparent text-base outline-none"
          />
        </div>
        <p aria-live="polite" className="sr-only">
          {query.trim() ? `${choices.length} ${choices.length === 1 ? "result" : "results"}` : ""}
        </p>
        <ul id={`${ids}-list`} role="listbox" aria-label="Results" className="max-h-96 overflow-y-auto p-1">
          {choices.map((choice, index) => (
            <li
              key={choice.id}
              id={`${ids}-${choice.id}`}
              role="option"
              aria-selected={index === active}
              onMouseMove={() => setActive(index)}
              onClick={() => go(choice)}
              className={`flex cursor-pointer items-center gap-2 rounded-md px-3 py-2 text-sm ${index === active ? "bg-accent-soft text-accent" : ""}`}
            >
              {choice.icon}
              <span className="font-medium">{choice.label}</span>
              {choice.detail && <span className="truncate text-muted">{choice.detail}</span>}
            </li>
          ))}
        </ul>
      </dialog>
    </>
  );
}
