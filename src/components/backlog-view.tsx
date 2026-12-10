"use client";

import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  pointerWithin,
  rectIntersection,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type Announcements,
  type CollisionDetection,
  type DragEndEvent,
} from "@dnd-kit/core";
import { ChevronDown, GripVertical, Plus } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useId, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";

import { moveCardAction } from "@/app/projects/board-actions";
import {
  createBacklogItemAction,
  createSprintAction,
  deleteSprintAction,
  getBacklogRowAction,
  moveSprintAction,
  planItemsAction,
  startSprintAction,
  updateSprintAction,
} from "@/app/projects/sprint-actions";
import { dropTargets, QUICK_FILTER_LABELS, QUICK_FILTERS } from "@/modules/boards/board-rules";
import type { ProjectPermission } from "@/modules/permissions/project-permissions";
import { MAX_BACKLOG_ROWS, MAX_PLAN_ITEMS, type BacklogView as View } from "@/modules/sprints/sprint-rules";
import type { BacklogData, BacklogRow } from "@/modules/sprints/sprints";
import { formatEstimate, MAX_SUMMARY } from "@/modules/work-items/item-rules";

import { Avatar } from "./avatar";
import { formatDay } from "./dates";
import { EpicChip, ProgressBar } from "./epic-chip";
import { Badge, buttonClass, inputClass } from "./fields";
import { PriorityLabel, TypeIcon } from "./item-icons";
import { LiveRefresh } from "./live-refresh";
import { Menu, MenuDivider, MenuHeading } from "./menu";
import { SavedQuickFilters } from "./saved-quick-filters";
import { CompleteSprintPanel, SprintDetailsPanel, sprintMessage, type SprintDetails } from "./sprint-forms";
import { StatusLozenge } from "./status-lozenge";
import { newRequestKey } from "@/components/request-key";

type Row = BacklogRow;
type Sprint = BacklogData["sprints"][number];
type Totals = Sprint["totals"];
type Position = { afterItemId: string } | { beforeItemId: string } | null;
type Section = { id: string; title: string; sprint: Sprint | null; totals: Totals };

const BACKLOG = "backlog";
const WIDE = "(min-width: 640px)";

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

/** Rows in their new section and place, before the server confirms it. */
function moved(rows: Row[], ids: string[], section: string, position: Position): Row[] {
  const moving = ids.map((id) => rows.find((row) => row.id === id)!).map((row) => ({ ...row, section }));
  const rest = rows.filter((row) => !ids.includes(row.id));
  let at: number;
  if (position && "beforeItemId" in position) at = rest.findIndex((row) => row.id === position.beforeItemId);
  else if (position) at = rest.findIndex((row) => row.id === position.afterItemId) + 1;
  else {
    const last = rest.map((row) => row.section).lastIndexOf(section);
    at = last === -1 ? rest.length : last + 1;
  }
  if (at < 0) at = rest.length;
  return [...rest.slice(0, at), ...moving, ...rest.slice(at)];
}

/** A row read again after a live update, put where its section's order says (Phase 8 D23). */
function patched(rows: Row[], itemId: string, row: Row | null): Row[] {
  const rest = rows.filter((r) => r.id !== itemId);
  if (!row) return rest;
  const section = rest.filter((r) => r.section === row.section);
  const before = section[row.position - 1];
  if (before) {
    const at = rest.indexOf(before);
    return [...rest.slice(0, at), row, ...rest.slice(at)];
  }
  const last = section.at(-1);
  if (!last) return [...rest, row];
  const at = rest.indexOf(last) + 1;
  return [...rest.slice(0, at), row, ...rest.slice(at)];
}

function itemCount(count: number): string {
  return count === 1 ? "1 item" : `${count} items`;
}

/**
 * A project's backlog (5.1, Phase 8 D8 to D13, D17): sections of ranked rows the reader can view,
 * with totals of what they can view. Rows are dragged within and between sections, or moved from
 * each row's menu, which is the path for keyboards and phones (D10). Several rows can be selected
 * and moved together. Sprints are created, edited, started and completed here (D3 to D7).
 */
export function BacklogView({ backlog, view }: { backlog: BacklogData; view: View }) {
  const router = useRouter();
  const pathname = usePathname();
  const wide = useWide();
  const [rows, setRows] = useState(backlog.rows);
  const [sprintTotals, setSprintTotals] = useState(() => ({
    sprints: backlog.sprints,
    backlog: backlog.backlog.totals,
  }));
  const [shown, setShown] = useState(backlog.rows);
  if (shown !== backlog.rows) {
    setShown(backlog.rows);
    setRows(backlog.rows);
    setSprintTotals({ sprints: backlog.sprints, backlog: backlog.backlog.totals });
  }
  const [selected, setSelected] = useState<string[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [said, setSaid] = useState("");
  const [panel, setPanel] = useState<{ kind: "edit" | "start" | "complete" | "delete"; sprintId: string } | null>(null);
  const [dragging, setDragging] = useState<Row | null>(null);
  const [search, setSearch] = useState(view.text);
  const permissions = useMemo(() => new Set<ProjectPermission>(backlog.permissions), [backlog.permissions]);
  const mayEdit = permissions.has("items.edit");
  const mayManage = permissions.has("sprints.manage");
  const scrum = backlog.kind === "scrum";
  const unit = backlog.project.estimateUnit;
  const saved = view.saved ?? [];
  const filtered = view.filters.length > 0 || saved.length > 0 || view.text !== "" || view.epic !== undefined;
  const searchId = useId();
  const dndId = useId();

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor),
  );

  const sections: Section[] = [
    ...sprintTotals.sprints.map((sprint) => ({
      id: sprint.id,
      title: sprint.name,
      sprint: backlog.sprints.find((s) => s.id === sprint.id) ?? null,
      totals: sprint.totals,
    })),
    {
      id: BACKLOG,
      title: scrum ? "Backlog" : (backlog.kanban?.columnName ?? "Backlog"),
      sprint: null,
      totals: sprintTotals.backlog,
    },
  ];
  const sectionName = (id: string) => sections.find((section) => section.id === id)?.title ?? "the backlog";
  const hasActive = backlog.sprints.some((sprint) => sprint.state === "active");
  const keyOf = (id: string | number) => rows.find((row) => row.id === id)?.key ?? "";

  const address = (change: Partial<View>) => {
    const next = { ...view, ...change };
    const params = new URLSearchParams();
    if (next.filters.length > 0) params.set("filter", next.filters.join(","));
    if (next.saved && next.saved.length > 0) params.set("saved", next.saved.join(","));
    if (next.text) params.set("q", next.text);
    if (next.rows > backlog.rowsPerBacklog || change.rows) params.set("rows", String(next.rows));
    if (next.epic !== undefined) params.set("epic", String(next.epic));
    const query = params.toString();
    return query ? `${pathname}?${query}` : pathname;
  };

  /** Another person's change to one item: read just that row again (D23). */
  const onItem = async (itemId: string): Promise<boolean> => {
    const result = await getBacklogRowAction({
      projectKey: backlog.project.key,
      itemId,
      view: {
        filter: view.filters.join(","),
        saved: saved.join(","),
        q: view.text,
        rows: String(view.rows),
        epic: view.epic === undefined ? undefined : String(view.epic),
      },
    });
    if (!result.ok) return false;
    const { row, sprints, backlog: totals } = result.value;
    setSprintTotals((current) => ({
      sprints: current.sprints.map((sprint) => ({
        ...sprint,
        totals: sprints.find((s) => s.id === sprint.id)?.totals ?? sprint.totals,
      })),
      backlog: totals.totals,
    }));
    setRows((current) => patched(current, itemId, row));
    return true;
  };

  /** Moves rows to a section, next to a visible row there, and ranks them (D10). */
  const plan = async (ids: string[], section: string, position: Position) => {
    const before = rows;
    setRows(moved(rows, ids, section, position));
    setMessage(null);
    const result = await planItemsAction({
      itemIds: ids,
      sprintId: scrum && section !== BACKLOG ? section : null,
      position,
      requestKey: newRequestKey(),
    });
    const problem = sprintMessage(result);
    if (problem) {
      setRows(before);
      setMessage(`${ids.length === 1 ? keyOf(ids[0]) : `${ids.length} items`} weren't moved. ${problem}`);
      router.refresh();
      return;
    }
    setSelected([]);
    setSaid(`${ids.length === 1 ? keyOf(ids[0]) : `${ids.length} items`} moved to ${sectionName(section)}.`);
    router.refresh();
  };

  /** Into another section at its bottom, or within one next to a row. */
  const moveTo = (ids: string[], section: string, position?: Position) => {
    if (position !== undefined) {
      void plan(ids, section, position);
      return;
    }
    const last = rows.filter((row) => row.section === section && !ids.includes(row.id)).at(-1);
    void plan(ids, section, last ? { afterItemId: last.id } : null);
  };

  /** Kanban: from the backlog into the next column, through the board's move (D17). */
  const toBoard = async (row: Row) => {
    const next = backlog.kanban?.next;
    if (!backlog.kanban || !next) return;
    const statuses = backlog.kanban.statuses.filter((status) => next.statusIds.includes(status.id));
    const [target] = dropTargets(statuses, row.statusId, backlog.kanban.transitions, permissions);
    setMessage(null);
    const result = await moveCardAction({
      itemId: row.id,
      shownStatusId: row.statusId,
      toStatusId: (target ?? statuses[0])?.id ?? row.statusId,
      position: null,
      requestKey: newRequestKey(),
    });
    if (!result.ok || result.value.outcome === "refused") {
      const text = result.ok ? (result.value.outcome === "refused" ? result.value.message : "") : result.message;
      setMessage(`${row.key} wasn't moved. ${text}`);
      return;
    }
    setSaid(`${row.key} moved to ${next.name}.`);
    router.refresh();
  };

  const collision: CollisionDetection = (args) => {
    const within = pointerWithin(args);
    const hits = within.length > 0 ? within : rectIntersection(args);
    const onRow = hits.find((hit) => String(hit.id).startsWith("row:") && hit.id !== `row:${args.active.id}`);
    if (onRow) return [onRow];
    return hits.filter((hit) => String(hit.id).startsWith("section:")).slice(0, 1);
  };

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    setDragging(null);
    const row = rows.find((r) => r.id === active.id);
    if (!row || !over) return;
    // A selected row carries the whole selection, in the order shown.
    const ids = selected.includes(row.id)
      ? rows.filter((r) => selected.includes(r.id)).map((r) => r.id)
      : [row.id];
    const id = String(over.id);
    if (id.startsWith("row:")) {
      const target = rows.find((r) => r.id === id.slice(4));
      if (!target || ids.includes(target.id)) return;
      const dragged = active.rect.current.translated;
      const below = dragged ? dragged.top + dragged.height / 2 > over.rect.top + over.rect.height / 2 : false;
      moveTo(ids, target.section, below ? { afterItemId: target.id } : { beforeItemId: target.id });
      return;
    }
    const section = id.slice("section:".length);
    if (section === row.section && ids.length === 1) return;
    moveTo(ids, section);
  };

  const announcements: Announcements = {
    onDragStart: ({ active }) => `Picked up ${keyOf(active.id)}.`,
    onDragOver: ({ active, over }) =>
      over ? `${keyOf(active.id)} is over ${describe(String(over.id))}.` : `${keyOf(active.id)} is over nothing.`,
    onDragEnd: ({ active, over }) =>
      over ? `${keyOf(active.id)} dropped on ${describe(String(over.id))}.` : `${keyOf(active.id)} put back.`,
    onDragCancel: ({ active }) => `Moving ${keyOf(active.id)} was cancelled.`,
  };
  const describe = (id: string) => (id.startsWith("row:") ? keyOf(id.slice(4)) : sectionName(id.slice(8)));

  const sprintCommand = async (run: () => ReturnType<typeof updateSprintAction>): Promise<string | null> => {
    const problem = sprintMessage(await run());
    if (!problem) {
      setPanel(null);
      router.refresh();
    }
    return problem;
  };

  const content = (
    <div className="space-y-6">
      {sections.map((section) => {
        const list = rows.filter((row) => row.section === section.id);
        return (
          <SectionBlock
            key={section.id}
            section={section}
            scrum={scrum}
            unit={unit}
            filtered={filtered}
            wide={wide}
            actions={
              section.sprint && mayManage ? (
                <SprintActions
                  sprint={section.sprint}
                  first={section.sprint.state === "planned" && sections.findIndex((s) => s.sprint?.state === "planned") === sections.indexOf(section)}
                  last={section.sprint.state === "planned" && sections[sections.indexOf(section) + 1]?.id === BACKLOG}
                  mayStart={!hasActive}
                  onPanel={(kind) => setPanel({ kind, sprintId: section.id })}
                  onMove={(direction) =>
                    void sprintCommand(() =>
                      moveSprintAction({ sprintId: section.id, version: section.sprint!.version, direction }),
                    ).then((problem) => problem && setMessage(problem))
                  }
                />
              ) : null
            }
            panel={
              panel?.sprintId === section.id && section.sprint ? (
                panel.kind === "complete" && backlog.active ? (
                  <CompleteSprintPanel sprint={backlog.active} onCancel={() => setPanel(null)} />
                ) : panel.kind === "delete" ? (
                  <ConfirmDelete
                    name={section.sprint.name}
                    count={section.totals.count}
                    onCancel={() => setPanel(null)}
                    onConfirm={() =>
                      sprintCommand(() =>
                        deleteSprintAction({ sprintId: section.id, version: section.sprint!.version }),
                      )
                    }
                  />
                ) : (
                  <SprintDetailsPanel
                    heading={panel.kind === "start" ? `Start ${section.sprint.name}` : `Edit ${section.sprint.name}`}
                    initial={section.sprint satisfies SprintDetails}
                    starting={panel.kind === "start" || section.sprint.state === "active"}
                    submitLabel={panel.kind === "start" ? "Start sprint" : "Save sprint"}
                    onCancel={() => setPanel(null)}
                    onSubmit={(details) =>
                      sprintCommand(() =>
                        panel.kind === "start"
                          ? startSprintAction({
                              sprintId: section.id,
                              version: section.sprint!.version,
                              details,
                              requestKey: newRequestKey(),
                            })
                          : updateSprintAction({ sprintId: section.id, version: section.sprint!.version, details }),
                      )
                    }
                  />
                )
              ) : null
            }
            footer={
              <>
                {section.id === BACKLOG &&
                  section.totals.matching > list.length &&
                  backlog.rowsPerBacklog < MAX_BACKLOG_ROWS && (
                    <p className="mt-2 text-sm">
                      <Link className="text-link" href={address({ rows: backlog.rowsPerBacklog + 100 })}>
                        Show more items
                      </Link>
                    </p>
                  )}
                {backlog.create && backlog.create.types.length > 0 && backlog.create.priorityId &&
                  (section.id === BACKLOG || mayEdit) && (
                    <InlineCreate
                      projectId={backlog.project.id}
                      projectKey={backlog.project.key}
                      sectionName={section.title}
                      sprintId={scrum && section.id !== BACKLOG ? section.id : null}
                      types={backlog.create.types}
                      priorityId={backlog.create.priorityId}
                    />
                  )}
              </>
            }
          >
            {list.length === 0 ? (
              <li className="px-3 py-3 text-sm text-muted">
                {filtered
                  ? "Nothing here matches the filters."
                  : section.sprint
                    ? "No items yet. Drag items here, or use an item's menu."
                    : scrum
                      ? "The backlog is empty."
                      : "Nothing is waiting here."}
              </li>
            ) : (
              list.map((row, index) => (
                <RowItem
                  key={row.id}
                  row={row}
                  unit={unit}
                  scrum={scrum}
                  draggable={wide && mayEdit}
                  selectable={mayEdit}
                  selected={selected.includes(row.id)}
                  onSelect={(on) =>
                    setSelected((current) => (on ? [...current, row.id] : current.filter((id) => id !== row.id)))
                  }
                  menu={
                    <RowMenu
                      row={row}
                      index={index}
                      list={list}
                      sections={sections}
                      mayEdit={mayEdit}
                      scrum={scrum}
                      nextColumn={
                        backlog.kanban?.next && permissions.has("items.transition") ? backlog.kanban.next.name : null
                      }
                      onMove={moveTo}
                      onToBoard={() => void toBoard(row)}
                    />
                  }
                />
              ))
            )}
          </SectionBlock>
        );
      })}
    </div>
  );

  const main = (
    <div>
      <LiveRefresh topic={{ project: backlog.project.id }} onItem={onItem} />
      <div className="mb-4 flex flex-wrap items-end gap-x-6 gap-y-3">
        <form
          role="search"
          onSubmit={(event) => {
            event.preventDefault();
            router.replace(address({ text: search.trim() }));
          }}
          className="flex items-end gap-2"
        >
          <div>
            <label htmlFor={searchId} className="mb-1 block text-sm font-medium">
              Find in the backlog
            </label>
            <input
              id={searchId}
              type="search"
              maxLength={100}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Key or words"
              className={`py-1 text-sm ${inputClass}`}
            />
          </div>
          <button type="submit" className={buttonClass("secondary")}>
            Find
          </button>
        </form>
        <div role="group" aria-label="Quick filters" className="flex flex-wrap gap-2">
          {QUICK_FILTERS.map((filter) => {
            const on = view.filters.includes(filter);
            return (
              <button
                key={filter}
                type="button"
                aria-pressed={on}
                onClick={() =>
                  router.replace(
                    address({ filters: on ? view.filters.filter((f) => f !== filter) : [...view.filters, filter] }),
                  )
                }
                className={`min-h-9 rounded-full border px-3 text-sm ${
                  on ? "border-accent bg-accent-soft font-semibold text-accent" : "border-line hover:bg-hover"
                }`}
              >
                {QUICK_FILTER_LABELS[filter]}
              </button>
            );
          })}
          <SavedQuickFilters
            filters={backlog.quickFilters}
            chosen={saved}
            onChange={(next) => router.replace(address({ saved: next }))}
          />
        </div>
        {scrum && mayManage && (
          <button
            type="button"
            className={buttonClass("secondary")}
            onClick={() =>
              void createSprintAction({ projectId: backlog.project.id, name: null }).then((result) => {
                const problem = sprintMessage(result);
                setMessage(problem);
                if (!problem) {
                  setSaid("Sprint created.");
                  router.refresh();
                }
              })
            }
          >
            <Plus aria-hidden size={16} />
            Create sprint
          </button>
        )}
      </div>

      {selected.length > 0 && (
        <SelectionBar
          count={selected.length}
          sections={sections}
          scrum={scrum}
          onMove={(section) => moveTo(rows.filter((r) => selected.includes(r.id)).map((r) => r.id), section)}
          onClear={() => setSelected([])}
        />
      )}

      <div aria-live="polite" className="sr-only">
        {said}
      </div>
      <div aria-live="polite">
        {message && (
          <p role="alert" className="mb-3 rounded-md border-l-4 border-warning bg-warning-soft px-3 py-2 text-sm">
            {message}
          </p>
        )}
      </div>

      {wide && mayEdit ? (
        <DndContext
          id={dndId}
          sensors={sensors}
          collisionDetection={collision}
          onDragStart={({ active }) => setDragging(rows.find((r) => r.id === active.id) ?? null)}
          onDragEnd={onDragEnd}
          onDragCancel={() => setDragging(null)}
          accessibility={{
            announcements,
            screenReaderInstructions: {
              draggable:
                "To move an item, press space or enter, use the arrow keys, then press space or enter to drop it, or escape to cancel. Each item's menu also moves it.",
            },
          }}
        >
          {content}
          <DragOverlay>
            {dragging && (
              <div className="max-w-lg rotate-1 rounded-md border border-accent bg-raised px-3 py-2 text-sm shadow-lg">
                <span className="font-semibold">{dragging.key}</span> {dragging.summary}
                {selected.includes(dragging.id) && selected.length > 1 && (
                  <span className="ml-2 text-muted">and {selected.length - 1} more</span>
                )}
              </div>
            )}
          </DragOverlay>
        </DndContext>
      ) : (
        content
      )}
    </div>
  );

  // The epics panel (Phase 9 D19), beside the sections on wide screens and above them on narrow ones.
  if (backlog.epics.length === 0 && view.epic === undefined) return main;
  return (
    <div className="grid gap-6 lg:grid-cols-[15rem_minmax(0,1fr)]">
      <EpicsPanel
        epics={backlog.epics}
        unit={unit}
        chosen={view.epic}
        href={(epic) => address({ epic })}
      />
      <div className="min-w-0">{main}</div>
    </div>
  );
}

/** Open epics the reader can view, with progress; choosing one shows only its items (Phase 9 D19). */
function EpicsPanel({
  epics,
  unit,
  chosen,
  href,
}: {
  epics: BacklogData["epics"];
  unit: "points" | "hours";
  chosen: View["epic"];
  href: (epic: View["epic"]) => string;
}) {
  const choice = (label: ReactNode, epic: View["epic"], key: string) => (
    <li key={key}>
      <Link
        href={href(epic)}
        aria-current={chosen === epic ? "true" : undefined}
        className={`block rounded-md px-2 py-1.5 text-sm ${
          chosen === epic ? "bg-accent-soft font-semibold text-accent" : "hover:bg-hover"
        }`}
      >
        {label}
      </Link>
    </li>
  );
  return (
    <nav aria-label="Epics" className="min-w-0">
      <h2 className="mb-1 text-sm font-semibold">Epics</h2>
      <ul className="space-y-0.5">
        {choice("All items", undefined, "all")}
        {epics.map((epic) =>
          choice(
            <span className="block min-w-0">
              <span className="block truncate">
                <span className="text-muted">{epic.key}</span> {epic.summary}
              </span>
              <ProgressBar progress={epic.progress} unit={unit} words="hidden" />
            </span>,
            epic.number,
            epic.id,
          ),
        )}
        {choice("No epic", "none", "none")}
      </ul>
    </nav>
  );
}

function SectionBlock({
  section,
  scrum,
  unit,
  filtered,
  wide,
  actions,
  panel,
  footer,
  children,
}: {
  section: Section;
  scrum: boolean;
  unit: "points" | "hours";
  filtered: boolean;
  wide: boolean;
  actions: ReactNode;
  panel: ReactNode;
  footer: ReactNode;
  children: ReactNode;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: `section:${section.id}`, disabled: !wide });
  const headingId = `section-${section.id}`;
  const { totals, sprint } = section;
  return (
    <section
      ref={setNodeRef}
      aria-labelledby={headingId}
      data-testid="backlog-section"
      data-section={section.title}
      className={`rounded-lg border bg-sidebar p-3 ${isOver ? "border-accent" : "border-line"}`}
    >
      <div className="mb-2 flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 id={headingId} className="flex flex-wrap items-center gap-2 text-base font-semibold">
            <span className="break-words">{section.title}</span>
            {sprint?.state === "active" && <Badge kind="accent">Running</Badge>}
          </h2>
          <p className="text-sm text-muted">
            {sprint?.startDate && sprint.endDate && `${formatDay(sprint.startDate)} to ${formatDay(sprint.endDate)} · `}
            {itemCount(totals.count)}
            {totals.count > 0 && ` · ${formatEstimate(totals.estimate, unit)}`}
            {totals.unestimated > 0 && ` · ${totals.unestimated} not estimated`}
            {filtered && ` · ${totals.matching} match`}
          </p>
          {sprint?.goal && <p className="mt-1 text-sm whitespace-pre-line break-words">Goal: {sprint.goal}</p>}
          {!scrum && !sprint && (
            <p className="mt-1 text-sm text-muted">These items wait here until they move onto the board.</p>
          )}
        </div>
        {actions}
      </div>
      {panel}
      <ul className="divide-y divide-line rounded-md border border-line bg-raised">{children}</ul>
      {footer}
    </section>
  );
}

function RowItem({
  row,
  unit,
  scrum,
  draggable,
  selectable,
  selected,
  onSelect,
  menu,
}: {
  row: Row;
  unit: "points" | "hours";
  scrum: boolean;
  draggable: boolean;
  selectable: boolean;
  selected: boolean;
  onSelect: (on: boolean) => void;
  menu: ReactNode;
}) {
  const { setNodeRef: setDragNode, setActivatorNodeRef, listeners, attributes, isDragging } = useDraggable({
    id: row.id,
    disabled: !draggable,
  });
  const { setNodeRef: setDropNode, isOver } = useDroppable({ id: `row:${row.id}`, disabled: !draggable });
  return (
    <li
      ref={(node) => {
        setDragNode(node);
        setDropNode(node);
      }}
      data-testid="backlog-row"
      data-key={row.key}
      className={`flex flex-wrap items-center gap-x-2 gap-y-1 px-2 py-2 text-sm sm:flex-nowrap ${
        isDragging ? "opacity-40" : ""
      } ${isOver && !isDragging ? "bg-accent-soft" : ""} ${selected ? "bg-hover" : ""}`}
    >
      {draggable && (
        <button
          type="button"
          ref={setActivatorNodeRef}
          {...listeners}
          {...attributes}
          aria-label={`Drag ${row.key}`}
          className="inline-flex min-h-6 min-w-6 shrink-0 cursor-grab items-center justify-center rounded text-muted hover:bg-hover"
        >
          <GripVertical aria-hidden size={16} />
        </button>
      )}
      {selectable && (
        <input
          type="checkbox"
          aria-label={`Select ${row.key}`}
          checked={selected}
          onChange={(event) => onSelect(event.target.checked)}
          className="shrink-0"
        />
      )}
      <TypeIcon icon={row.typeIcon} name={row.typeName} />
      <Link href={`/items/${row.key}`} className="shrink-0 text-link">
        {row.key}
      </Link>
      <Link href={`/items/${row.key}`} className="min-w-0 flex-1 break-words hover:text-accent">
        {row.summary}
      </Link>
      <span className="flex flex-wrap items-center gap-2 text-xs">
        {!scrum && row.parentKey && <span className="text-muted">in {row.parentKey}</span>}
        {row.epic && <EpicChip epic={row.epic} />}
        {row.subtasks > 0 && (
          <span className="text-muted">{row.subtasks === 1 ? "1 subtask" : `${row.subtasks} subtasks`}</span>
        )}
        <StatusLozenge name={row.statusName} category={row.statusCategory} />
        <PriorityLabel rank={row.priorityRank} name={row.priorityName} />
        <span className="min-w-14 rounded-full bg-sidebar px-1.5 text-center font-medium" title="Estimate">
          {row.estimate === null ? <span className="text-muted">–</span> : formatEstimate(row.estimate, unit)}
          {row.estimate === null && <span className="sr-only">Not estimated</span>}
        </span>
        {row.assigneeName ? (
          <>
            <Avatar name={row.assigneeName} size={22} />
            <span className="sr-only">Assigned to {row.assigneeName}</span>
          </>
        ) : (
          <span className="text-muted">Unassigned</span>
        )}
      </span>
      {menu}
    </li>
  );
}

/** The same moves as dragging, without dragging (D10). */
function RowMenu({
  row,
  index,
  list,
  sections,
  mayEdit,
  scrum,
  nextColumn,
  onMove,
  onToBoard,
}: {
  row: Row;
  index: number;
  list: Row[];
  sections: Section[];
  mayEdit: boolean;
  scrum: boolean;
  nextColumn: string | null;
  onMove: (ids: string[], section: string, position?: Position) => void;
  onToBoard: () => void;
}) {
  const targets = scrum && mayEdit ? sections.filter((section) => section.id !== row.section) : [];
  const ranks: { label: string; position: Position }[] = [];
  if (mayEdit && index > 0) {
    ranks.push({ label: "To the top", position: { beforeItemId: list[0].id } });
    ranks.push({ label: "Move up", position: { beforeItemId: list[index - 1].id } });
  }
  if (mayEdit && index < list.length - 1) {
    ranks.push({ label: "Move down", position: { afterItemId: list[index + 1].id } });
    ranks.push({ label: "To the bottom", position: { afterItemId: list[list.length - 1].id } });
  }
  if (targets.length === 0 && ranks.length === 0 && !nextColumn) return null;
  const item = "w-full rounded-md px-3 py-2 text-left text-sm hover:bg-hover";
  return (
    <Menu
      label={`Move ${row.key}`}
      buttonClassName="inline-flex min-h-6 min-w-6 items-center justify-center rounded text-muted hover:bg-hover"
      button={<ChevronDown aria-hidden size={16} />}
    >
      {targets.length > 0 && (
        <>
          <MenuHeading>Move to</MenuHeading>
          <ul>
            {targets.map((section) => (
              <li key={section.id}>
                <button type="button" className={item} onClick={() => onMove([row.id], section.id)}>
                  {section.title}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      {nextColumn && (
        <button type="button" className={item} onClick={onToBoard}>
          Move to the board ({nextColumn})
        </button>
      )}
      {(targets.length > 0 || nextColumn) && ranks.length > 0 && <MenuDivider />}
      {ranks.length > 0 && (
        <ul>
          {ranks.map((choice) => (
            <li key={choice.label}>
              <button type="button" className={item} onClick={() => onMove([row.id], row.section, choice.position)}>
                {choice.label}
              </button>
            </li>
          ))}
        </ul>
      )}
    </Menu>
  );
}

function SprintActions({
  sprint,
  first,
  last,
  mayStart,
  onPanel,
  onMove,
}: {
  sprint: Sprint;
  first: boolean;
  last: boolean;
  mayStart: boolean;
  onPanel: (kind: "edit" | "start" | "complete" | "delete") => void;
  onMove: (direction: "up" | "down") => void;
}) {
  const item = "w-full rounded-md px-3 py-2 text-left text-sm hover:bg-hover";
  return (
    <div className="flex items-center gap-2">
      {sprint.state === "planned" && mayStart && (
        <button type="button" onClick={() => onPanel("start")} className={buttonClass("secondary")}>
          Start sprint
        </button>
      )}
      {sprint.state === "active" && (
        <button type="button" onClick={() => onPanel("complete")} className={buttonClass("secondary")}>
          Complete sprint
        </button>
      )}
      <Menu label={`More for ${sprint.name}`} buttonClassName={buttonClass("quiet")} button={<ChevronDown aria-hidden size={16} />}>
        <button type="button" className={item} onClick={() => onPanel("edit")}>
          Edit sprint
        </button>
        {sprint.state === "planned" && (
          <>
            {!first && (
              <button type="button" className={item} onClick={() => onMove("up")}>
                Move sprint up
              </button>
            )}
            {!last && (
              <button type="button" className={item} onClick={() => onMove("down")}>
                Move sprint down
              </button>
            )}
            <button type="button" className={item} onClick={() => onPanel("delete")}>
              Delete sprint
            </button>
          </>
        )}
      </Menu>
    </div>
  );
}

function ConfirmDelete({
  name,
  count,
  onConfirm,
  onCancel,
}: {
  name: string;
  count: number;
  onConfirm: () => Promise<string | null>;
  onCancel: () => void;
}) {
  const [problem, setProblem] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  return (
    <div role="group" aria-label={`Delete ${name}`} className="my-3 rounded-md border border-line bg-raised p-3 text-sm">
      <p className="mb-2">
        Delete {name}?{" "}
        {count > 0 ? `Its ${itemCount(count)} go back to the backlog.` : "It holds no items you can see."}
      </p>
      <div className="flex gap-2">
        <button
          type="button"
          disabled={pending}
          className={buttonClass("danger")}
          onClick={() => {
            setPending(true);
            void onConfirm()
              .then(setProblem)
              .finally(() => setPending(false));
          }}
        >
          Delete sprint
        </button>
        <button type="button" disabled={pending} className={buttonClass("secondary")} onClick={onCancel}>
          Cancel
        </button>
      </div>
      {problem && (
        <p role="alert" className="mt-2 rounded-md border-l-4 border-danger bg-danger-soft px-3 py-2">
          {problem}
        </p>
      )}
    </div>
  );
}

/** Several rows chosen with their boxes, moved together (D10). */
function SelectionBar({
  count,
  sections,
  scrum,
  onMove,
  onClear,
}: {
  count: number;
  sections: Section[];
  scrum: boolean;
  onMove: (section: string) => void;
  onClear: () => void;
}) {
  const [target, setTarget] = useState(sections[0]?.id ?? BACKLOG);
  const id = useId();
  return (
    <div role="group" aria-label="Selected items" className="mb-3 flex flex-wrap items-end gap-2 rounded-md border border-accent bg-accent-soft px-3 py-2 text-sm">
      <span className="self-center font-medium">
        {count} selected{count > MAX_PLAN_ITEMS ? ` (up to ${MAX_PLAN_ITEMS} move at once)` : ""}
      </span>
      {scrum && (
        <>
          <label htmlFor={id} className="sr-only">
            Move the selected items to
          </label>
          <select id={id} value={target} onChange={(event) => setTarget(event.target.value)} className={`py-1 ${inputClass} w-auto`}>
            {sections.map((section) => (
              <option key={section.id} value={section.id}>
                {section.title}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={count > MAX_PLAN_ITEMS}
            className={buttonClass("primary")}
            onClick={() => onMove(target)}
          >
            Move
          </button>
        </>
      )}
      <button type="button" className={buttonClass("quiet")} onClick={onClear}>
        Clear selection
      </button>
    </div>
  );
}

/** A type and summary, made at the bottom of a section (D13). */
function InlineCreate({
  projectId,
  projectKey,
  sectionName,
  sprintId,
  types,
  priorityId,
}: {
  projectId: string;
  projectKey: string;
  sectionName: string;
  sprintId: string | null;
  types: { id: string; name: string; hasRequired: boolean }[];
  priorityId: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [type, setType] = useState(types[0].id);
  const [summary, setSummary] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [requestKey, setRequestKey] = useState(() => newRequestKey());
  const id = useId();
  if (!open) {
    return (
      <button type="button" className={`mt-2 ${buttonClass("quiet")}`} onClick={() => setOpen(true)}>
        <Plus aria-hidden size={16} />
        Create in {sectionName}
      </button>
    );
  }
  return (
    <form
      className="mt-2 flex flex-wrap items-end gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        setPending(true);
        void createBacklogItemAction({ projectId, itemTypeId: type, priorityId, summary, sprintId, requestKey })
          .then((result) => {
            if (!result.ok) {
              setProblem(result.message);
              return;
            }
            setProblem(null);
            setSummary("");
            setRequestKey(newRequestKey());
            router.refresh();
          })
          .finally(() => setPending(false));
      }}
    >
      <label className="text-sm font-medium">
        Type
        <select value={type} onChange={(event) => setType(event.target.value)} className={`mt-1 py-1 ${inputClass}`}>
          {types.map((option) => (
            <option key={option.id} value={option.id}>
              {option.name}
            </option>
          ))}
        </select>
      </label>
      <label htmlFor={id} className="min-w-48 flex-1 text-sm font-medium">
        Summary of the new item in {sectionName}
        <input
          id={id}
          autoFocus
          required
          maxLength={MAX_SUMMARY}
          value={summary}
          onChange={(event) => setSummary(event.target.value)}
          className={`mt-1 py-1 ${inputClass}`}
        />
      </label>
      {types.find((option) => option.id === type)?.hasRequired ? (
        <Link
          href={`/projects/${projectKey}/items/new?type=${type}&summary=${encodeURIComponent(summary)}`}
          className={buttonClass("primary")}
        >
          Open the full form
        </Link>
      ) : (
        <button type="submit" disabled={pending} className={buttonClass("primary")}>
          Create
        </button>
      )}
      <button type="button" className={buttonClass("secondary")} onClick={() => setOpen(false)}>
        Done
      </button>
      {types.find((option) => option.id === type)?.hasRequired && (
        <p className="w-full text-sm text-muted">
          This type has required fields, so it is created in the full form.
        </p>
      )}
      {problem && (
        <p role="alert" className="w-full rounded-md border-l-4 border-danger bg-danger-soft px-3 py-2 text-sm">
          {problem}
        </p>
      )}
    </form>
  );
}
