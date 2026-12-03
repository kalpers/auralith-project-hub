"use client";

import { ChevronDown, ChevronRight, MoreHorizontal } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type PointerEvent as ReactPointerEvent,
} from "react";

import { getTimelineRowAction, setItemDatesAction } from "@/app/projects/timeline-actions";
import type { TimelineData, TimelineRow } from "@/modules/work-items/timeline";
import {
  barShape,
  clashes,
  DAY_WIDTH,
  dayNumber,
  draggedDates,
  scaleMarks,
  snapToDays,
  timelineRange,
  ZOOM_LABELS,
  ZOOMS,
  type BarShape,
  type DragMode,
  type TimelineView as View,
} from "@/modules/work-items/timeline-rules";

import { formatDay } from "./dates";
import { ProgressBar } from "./epic-chip";
import { buttonClass, Field } from "./fields";
import { TypeIcon } from "./item-icons";
import { LiveRefresh } from "./live-refresh";
import { Menu } from "./menu";
import { menuItemClass } from "./menu-styles";
import { StatusLozenge } from "./status-lozenge";

/** Dragging needs room and a pointer; narrow screens use each row's "Edit dates" (D15). */
const WIDE = "(min-width: 640px)";
const ROW = 56;

function useWide(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const query = window.matchMedia(WIDE);
      query.addEventListener("change", onChange);
      return () => query.removeEventListener("change", onChange);
    },
    () => window.matchMedia(WIDE).matches,
    () => true,
  );
}

type Dates = { startDate: string | null; dueDate: string | null };
type Drag = { id: string; mode: DragMode; x: number; delta: number };

function epicNumber(key: string): number {
  return Number(key.slice(key.lastIndexOf("-") + 1));
}

function describeDates({ startDate, dueDate }: Dates): string {
  if (startDate && dueDate) return `${formatDay(startDate)} to ${formatDay(dueDate)}`;
  if (startDate) return `Starts ${formatDay(startDate)}`;
  if (dueDate) return `Due ${formatDay(dueDate)}`;
  return "No dates";
}

/** A row's place on the track: the bar's end and start, or a marker's day. */
function ends(shape: BarShape): { start: number; end: number } | null {
  if (shape.kind === "bar") return { start: shape.left, end: shape.left + shape.width };
  if (shape.kind === "marker") return { start: shape.left, end: shape.left };
  return null;
}

/**
 * The timeline (6.3, 6.4, Phase 9 D14 to D17): one row per epic, its children below it when
 * expanded, bars from start to due date, markers for one date, "blocks" links as lines, and a red
 * line with words where an item starts before its blocker ends. People who can edit items drag
 * bars on wide screens; every row's menu edits dates too.
 */
export function TimelineView({ timeline, view, today }: { timeline: TimelineData; view: View; today: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const wide = useWide();
  const [data, setData] = useState(timeline);
  const [shown, setShown] = useState(timeline);
  // A new read of the timeline (a refresh or a live update) replaces what is shown.
  if (shown !== timeline) {
    setShown(timeline);
    setData(timeline);
  }
  const [drag, setDrag] = useState<Drag | null>(null);
  const [editing, setEditing] = useState<TimelineRow | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [said, setSaid] = useState("");
  const region = useRef<HTMLDivElement>(null);
  const dayWidth = DAY_WIDTH[view.zoom];
  const mayDrag = wide && data.mayEdit;

  const rows = useMemo(() => {
    const list: TimelineRow[] = [];
    for (const epic of data.epics) {
      list.push(epic);
      list.push(...data.children.filter((child) => child.epicId === epic.id));
    }
    return list;
  }, [data.epics, data.children]);
  const byId = useMemo(() => new Map(rows.map((row) => [row.id, row])), [rows]);

  /** A row's dates as shown now, moved by a drag in progress. */
  const datesOf = (row: TimelineRow): Dates => {
    if (drag?.id === row.id && row.startDate && row.dueDate) {
      return draggedDates({ startDate: row.startDate, dueDate: row.dueDate }, drag.mode, drag.delta);
    }
    return { startDate: row.startDate, dueDate: row.dueDate };
  };

  const range = useMemo(
    () => timelineRange(rows.flatMap((row) => [row.startDate, row.dueDate]), today),
    [rows, today],
  );
  const width = (dayNumber(range.end) - dayNumber(range.start) + 1) * dayWidth;
  const marks = useMemo(() => scaleMarks(range, view.zoom), [range, view.zoom]);
  const todayLeft = (dayNumber(today) - dayNumber(range.start)) * dayWidth + dayWidth / 2;

  // Opens at today.
  useEffect(() => {
    const element = region.current;
    if (element) element.scrollLeft = Math.max(0, todayLeft - element.clientWidth / 3);
    // Only when the zoom changes, not on every update.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view.zoom]);

  const address = (change: Partial<View>) => {
    const next = { ...view, ...change };
    const params = new URLSearchParams();
    if (next.zoom !== "months") params.set("zoom", next.zoom);
    if (next.open.length > 0) params.set("open", next.open.join(","));
    if (next.showDone) params.set("done", "show");
    const query = params.toString();
    return query ? `${pathname}?${query}` : pathname;
  };
  const viewQuery = {
    zoom: view.zoom,
    open: view.open.join(","),
    done: view.showDone ? "show" : undefined,
  };

  // The blocking links between rows on the timeline, and the rows that start before a blocker ends.
  const lines = data.dependencies.flatMap((link) => {
    const from = byId.get(link.from);
    const to = byId.get(link.to);
    return from && to ? [{ ...link, fromRow: from, toRow: to, clash: clashes(datesOf(from), datesOf(to)) }] : [];
  });

  /** Another person's change to one item: read just that row again (D21). */
  const onItem = async (itemId: string): Promise<boolean> => {
    const result = await getTimelineRowAction({ projectKey: data.project.key, itemId, view: viewQuery });
    if (!result.ok) return false;
    const { row, epic, dependencies } = result.value;
    const before = byId.get(itemId);
    if (!row) {
      if (!before) return false;
      // An epic leaving takes its children with it; read it all again.
      if (before.level === "epic") return false;
      setData((current) => ({
        ...current,
        children: current.children.filter((child) => child.id !== itemId),
        dependencies: current.dependencies.filter((link) => link.from !== itemId && link.to !== itemId),
      }));
      return true;
    }
    // A new row, or one whose epic changed, changes the rows' order; read it all again.
    if (!before || before.epicId !== row.epicId) return false;
    setData((current) => {
      const swap = (list: TimelineRow[]) =>
        list.map((candidate) =>
          candidate.id === row.id ? row : epic && candidate.id === epic.id ? epic : candidate,
        );
      return {
        ...current,
        epics: swap(current.epics),
        children: swap(current.children),
        dependencies: [
          ...current.dependencies.filter((link) => link.from !== itemId && link.to !== itemId),
          ...dependencies,
        ],
      };
    });
    return true;
  };

  const patchDates = (id: string, dates: Dates) =>
    setData((current) => {
      const patch = (list: TimelineRow[]) => list.map((row) => (row.id === id ? { ...row, ...dates } : row));
      return { ...current, epics: patch(current.epics), children: patch(current.children) };
    });

  const save = async (row: TimelineRow, dates: Dates) => {
    const shownDates = { startDate: row.startDate, dueDate: row.dueDate };
    setMessage(null);
    patchDates(row.id, dates);
    const result = await setItemDatesAction({ itemId: row.id, shown: shownDates, ...dates });
    if (!result.ok) {
      patchDates(row.id, shownDates);
      setMessage(`${row.key} wasn't changed. ${result.message}`);
      return;
    }
    if (result.value.outcome === "conflict") {
      patchDates(row.id, result.value.current);
      setMessage(`Someone else changed the dates of ${row.key}. Its latest dates are shown; try again.`);
      return;
    }
    setSaid(`${row.key}: ${describeDates(dates)}.`);
  };

  const startDrag = (event: ReactPointerEvent<HTMLElement>, row: TimelineRow, mode: DragMode) => {
    if (!mayDrag || event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    setDrag({ id: row.id, mode, x: event.clientX, delta: 0 });
  };
  const moveDrag = (event: ReactPointerEvent<HTMLElement>) => {
    if (!drag) return;
    const delta = snapToDays(event.clientX - drag.x, dayWidth);
    if (delta !== drag.delta) setDrag({ ...drag, delta });
  };
  const endDrag = (row: TimelineRow) => {
    if (!drag) return;
    const moved = drag.delta !== 0 ? datesOf(row) : null;
    setDrag(null);
    if (moved) void save(row, moved);
  };

  const toggle = (epic: TimelineRow) => {
    const number = epicNumber(epic.key);
    const open = view.open.includes(number)
      ? view.open.filter((candidate) => candidate !== number)
      : [...view.open, number];
    router.push(address({ open }), { scroll: false });
  };

  return (
    <div>
      <LiveRefresh topic={{ project: data.project.id }} onItem={onItem} />
      <div aria-live="polite" className="sr-only">
        {said}
      </div>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <nav aria-label="Zoom" className="inline-flex rounded-md border border-line p-0.5">
          {ZOOMS.map((zoom) => (
            <Link
              key={zoom}
              href={address({ zoom })}
              scroll={false}
              aria-current={zoom === view.zoom ? "true" : undefined}
              className={`rounded px-3 py-1 text-sm ${
                zoom === view.zoom ? "bg-accent-soft font-semibold text-accent" : "text-fg hover:bg-hover"
              }`}
            >
              {ZOOM_LABELS[zoom]}
            </Link>
          ))}
        </nav>
        <Link href={address({ showDone: !view.showDone })} scroll={false} className={buttonClass("secondary")}>
          {view.showDone ? "Hide done epics" : "Show done epics"}
        </Link>
        <button
          type="button"
          className={buttonClass("quiet")}
          onClick={() => {
            const element = region.current;
            if (element) element.scrollTo({ left: Math.max(0, todayLeft - element.clientWidth / 3), behavior: "smooth" });
          }}
        >
          Today
        </button>
      </div>
      <div aria-live="polite">
        {message && (
          <p role="alert" className="mb-3 rounded-md border-l-4 border-danger bg-danger-soft px-3 py-2 text-sm">
            {message}
          </p>
        )}
      </div>

      {editing && (
        <DatesDialog
          row={editing}
          onSave={(dates) => {
            setEditing(null);
            void save(editing, dates);
          }}
          onCancel={() => setEditing(null)}
        />
      )}

      {data.epics.length === 0 ? (
        <p className="text-sm text-muted">
          {view.showDone ? "No epics yet." : "No open epics."} Epics you create appear here.
        </p>
      ) : (
        <div
          ref={region}
          role="region"
          aria-label="Timeline"
          tabIndex={0}
          className="relative overflow-x-auto rounded-lg border border-line [--timeline-label:15rem] sm:[--timeline-label:20rem]"
        >
          <div className="relative" style={{ minWidth: `calc(var(--timeline-label) + ${width}px)` }}>
            <div className="flex h-8 border-b border-line text-xs text-muted" aria-hidden>
              <div className="sticky left-0 z-20 w-(--timeline-label) shrink-0 border-r border-line bg-canvas px-3 py-2 font-medium">
                Item
              </div>
              <div className="relative" style={{ width }}>
                {marks.map((mark) => (
                  <span
                    key={`${mark.left}-${mark.label}`}
                    className="absolute top-0 h-8 truncate border-l border-line px-1.5 py-2"
                    style={{ left: mark.left, width: mark.width }}
                  >
                    {mark.label}
                  </span>
                ))}
              </div>
            </div>

            <ol aria-label="Epics and their items">
              {rows.map((row) => {
                const dates = datesOf(row);
                const shape = barShape(dates, range.start, dayWidth);
                const blockers = lines.filter((line) => line.to === row.id && line.clash);
                const open = row.level === "epic" && view.open.includes(epicNumber(row.key));
                const child = row.level !== "epic";
                const dragging = drag?.id === row.id;
                return (
                  <li key={row.id} className="flex border-b border-line last:border-b-0" style={{ height: ROW }}>
                    <div
                      className={`sticky left-0 z-20 flex w-(--timeline-label) focus-within:z-30 shrink-0 items-start gap-1.5 border-r border-line bg-canvas py-1.5 pr-1 ${
                        child ? "pl-8" : "pl-1"
                      }`}
                    >
                      {row.level === "epic" &&
                        (row.children ? (
                          <button
                            type="button"
                            aria-expanded={open}
                            aria-label={`${open ? "Hide" : "Show"} the items of ${row.key}`}
                            onClick={() => toggle(row)}
                            className="inline-flex size-7 shrink-0 items-center justify-center rounded text-muted hover:bg-hover hover:text-fg"
                          >
                            {open ? <ChevronDown aria-hidden size={16} /> : <ChevronRight aria-hidden size={16} />}
                          </button>
                        ) : (
                          <span className="size-7 shrink-0" />
                        ))}
                      <div className="min-w-0 flex-1">
                        <p className="flex min-w-0 items-center gap-1.5 text-sm">
                          <TypeIcon icon={row.typeIcon} name={row.typeName} />
                          <Link href={`/items/${row.key}`} className="shrink-0 text-link">
                            {row.key}
                          </Link>
                          <span className="truncate" title={row.summary}>
                            {row.summary}
                          </span>
                        </p>
                        <p className="mt-0.5 flex min-w-0 items-center gap-2 text-xs text-muted">
                          <StatusLozenge name={row.statusName} category={row.statusCategory} />
                          {row.progress ? (
                            <ProgressBar progress={row.progress} unit={data.project.estimateUnit} words="hidden" />
                          ) : null}
                          <span className="truncate">{describeDates(dates)}</span>
                          {blockers.length > 0 && (
                            <span className="truncate font-medium text-danger">
                              Starts before {blockers.map((line) => line.fromRow.key).join(", ")} ends
                            </span>
                          )}
                        </p>
                      </div>
                      <Menu
                        label={`More for ${row.key}`}
                        button={<MoreHorizontal aria-hidden size={16} />}
                        buttonClassName="inline-flex size-7 items-center justify-center rounded text-muted hover:bg-hover hover:text-fg"
                      >
                        <Link href={`/items/${row.key}`} className={menuItemClass}>
                          Open {row.key}
                        </Link>
                        {data.mayEdit && (
                          <button type="button" className={menuItemClass} onClick={() => setEditing(row)}>
                            Edit dates
                          </button>
                        )}
                      </Menu>
                    </div>
                    <div className="relative" style={{ width }} aria-hidden>
                      {shape.kind === "bar" && (
                        <div
                          data-testid={`bar-${row.key}`}
                          title={`${row.key}: ${describeDates(dates)}`}
                          onPointerDown={(event) => startDrag(event, row, "move")}
                          onPointerMove={moveDrag}
                          onPointerUp={() => endDrag(row)}
                          onPointerCancel={() => setDrag(null)}
                          className={`absolute top-3 flex h-7 items-center overflow-hidden rounded-md text-xs font-medium ${
                            row.level === "epic" ? "bg-accent text-on-accent" : "border border-accent bg-accent-soft text-fg"
                          } ${mayDrag ? "cursor-grab touch-none select-none" : ""} ${dragging ? "cursor-grabbing opacity-80" : ""}`}
                          style={{ left: shape.left, width: Math.max(shape.width, 4) }}
                        >
                          {mayDrag && (
                            <span
                              onPointerDown={(event) => startDrag(event, row, "start")}
                              className="absolute inset-y-0 left-0 w-2 cursor-ew-resize"
                            />
                          )}
                          <span className="truncate px-2">{row.summary}</span>
                          {mayDrag && (
                            <span
                              onPointerDown={(event) => startDrag(event, row, "end")}
                              className="absolute inset-y-0 right-0 w-2 cursor-ew-resize"
                            />
                          )}
                        </div>
                      )}
                      {shape.kind === "marker" && (
                        <span
                          data-testid={`marker-${row.key}`}
                          title={`${row.key}: ${describeDates(dates)}`}
                          className={`absolute top-[1.125rem] size-3 -translate-x-1/2 rotate-45 ${
                            row.level === "epic" ? "bg-accent" : "border-2 border-accent bg-canvas"
                          }`}
                          style={{ left: shape.left }}
                        />
                      )}
                      {shape.kind === "none" && (
                        <span className="sticky left-(--timeline-label) inline-block px-3 pt-4 text-xs text-muted">
                          No dates
                        </span>
                      )}
                    </div>
                  </li>
                );
              })}
            </ol>

            <div
              aria-hidden
              className="pointer-events-none absolute top-8 bottom-0 left-(--timeline-label) z-10"
              style={{ width }}
            >
              <span className="absolute inset-y-0 w-0.5 bg-accent" style={{ left: todayLeft }} title="Today" />
              <svg width={width} height={rows.length * ROW} className="absolute top-0 left-0 overflow-visible">
                {lines.map((line) => {
                  const fromIndex = rows.indexOf(line.fromRow);
                  const toIndex = rows.indexOf(line.toRow);
                  const from = ends(barShape(datesOf(line.fromRow), range.start, dayWidth));
                  const to = ends(barShape(datesOf(line.toRow), range.start, dayWidth));
                  if (!from || !to) return null;
                  const x1 = from.end;
                  const y1 = fromIndex * ROW + ROW / 2;
                  const x2 = to.start;
                  const y2 = toIndex * ROW + ROW / 2;
                  const bend = Math.max(16, Math.abs(x2 - x1) / 2);
                  return (
                    <g
                      key={`${line.from}-${line.to}`}
                      data-testid={`line-${line.fromRow.key}-${line.toRow.key}`}
                      data-clash={line.clash ? "yes" : "no"}
                      className={line.clash ? "stroke-danger text-danger" : "stroke-muted text-muted"}
                    >
                      <path
                        d={`M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`}
                        fill="none"
                        strokeWidth={line.clash ? 2 : 1.5}
                        strokeDasharray={line.clash ? undefined : "4 3"}
                      />
                      <circle cx={x2} cy={y2} r={3} className="fill-current" stroke="none" />
                    </g>
                  );
                })}
              </svg>
            </div>
          </div>
        </div>
      )}
      {data.mayEdit && (
        <p className="mt-2 text-sm text-muted">
          {wide
            ? "Drag a bar to move it, or its ends to change one date. Each row's menu edits dates too."
            : "Each row's menu edits its dates."}
        </p>
      )}
    </div>
  );
}

/** Start and due dates for one row, the path for keyboards and narrow screens (D15). */
function DatesDialog({
  row,
  onSave,
  onCancel,
}: {
  row: TimelineRow;
  onSave: (dates: Dates) => void;
  onCancel: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const headingId = useId();
  const [startDate, setStartDate] = useState(row.startDate ?? "");
  const [dueDate, setDueDate] = useState(row.dueDate ?? "");
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
  }, []);

  return (
    <dialog
      ref={dialog}
      aria-labelledby={headingId}
      onCancel={(event) => {
        event.preventDefault();
        onCancel();
      }}
      className="m-auto w-[min(26rem,calc(100vw-2rem))] rounded-lg border border-line bg-raised p-4 text-fg shadow-lg backdrop:bg-black/40"
    >
      <form
        method="dialog"
        onSubmit={(event) => {
          event.preventDefault();
          if (startDate && dueDate && startDate > dueDate) {
            setProblem("The start date must be on or before the due date.");
            return;
          }
          onSave({ startDate: startDate || null, dueDate: dueDate || null });
        }}
        className="space-y-3"
      >
        <h2 id={headingId} className="text-lg font-semibold">
          Dates of {row.key}
        </h2>
        <Field
          label="Start date"
          type="date"
          required={false}
          value={startDate}
          onChange={(event) => setStartDate(event.target.value)}
        />
        <Field
          label="Due date"
          type="date"
          required={false}
          value={dueDate}
          onChange={(event) => setDueDate(event.target.value)}
        />
        {problem && (
          <p role="alert" className="text-sm text-danger">
            {problem}
          </p>
        )}
        <div className="flex gap-2">
          <button type="submit" className={buttonClass("primary")}>
            Save dates
          </button>
          <button type="button" onClick={onCancel} className={buttonClass("secondary")}>
            Cancel
          </button>
        </div>
      </form>
    </dialog>
  );
}
