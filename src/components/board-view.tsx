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
  type DragStartEvent,
} from "@dnd-kit/core";
import { ChevronDown, GripVertical } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useId, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";

import { getBoardCardAction, moveCardAction } from "@/app/projects/board-actions";
import {
  dropTargets,
  MAX_CARDS_PER_COLUMN,
  overLimit,
  QUICK_FILTER_LABELS,
  QUICK_FILTERS,
  SWIMLANE_LABELS,
  SWIMLANES,
  type QuickFilter,
  type Swimlane,
} from "@/modules/boards/board-rules";
import type { BoardView as BoardData } from "@/modules/boards/boards";
import type { EstimateUnit, ProjectPermission } from "@/modules/permissions/project-permissions";
import { formatEstimate } from "@/modules/work-items/item-rules";
import {
  missingFields,
  REQUIRABLE_FIELD_LABELS,
  transitionLabel,
  transitionsFrom,
} from "@/modules/workflows/workflow-rules";

import { Avatar } from "./avatar";
import { formatDay } from "./dates";
import { EpicChip, ProgressBar } from "./epic-chip";
import { buttonClass, inputClass } from "./fields";
import { PriorityLabel, TypeIcon } from "./item-icons";
import { LiveRefresh } from "./live-refresh";
import { LocalTime } from "./local-time";
import { Menu, MenuDivider, MenuHeading } from "./menu";
import { SavedQuickFilters } from "./saved-quick-filters";
import { StatusLozenge } from "./status-lozenge";
import { newRequestKey } from "@/components/request-key";

type Card = BoardData["cards"][number];
type Column = BoardData["columns"][number];
type Position = { afterItemId: string } | { beforeItemId: string } | null;
type View = { lanes: Swimlane; filters: QuickFilter[]; saved: string[]; cards: number };
type Lane = { id: string; label: string | null; cards: Card[] };

const WIDE = "(min-width: 640px)";

/** Whether the window is at least phone-wide; boards drag only there (4.8, D13). */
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

function today(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

/** Cards grouped into swimlanes (4.4, D17), in board order within each. */
function lanesOf(cards: Card[], lanes: Swimlane): Lane[] {
  // With no cards there are no lanes to group by, but the columns still show.
  if (lanes === "none" || cards.length === 0) return [{ id: "all", label: null, cards }];
  const groups = new Map<string, Lane & { order: string | number }>();
  for (const card of cards) {
    const [id, label, order] =
      lanes === "assignee"
        ? card.assigneeId
          ? [card.assigneeId, card.assigneeName ?? "", `0${(card.assigneeName ?? "").toLowerCase()}`]
          : ["unassigned", "Unassigned", "1"]
        : lanes === "epic"
          ? // By the epics' rank, compared as the server does (Phase 9 D18).
            card.epic
            ? [card.epic.id, `${card.epic.key} ${card.epic.summary}`, `0${card.epic.rank}`]
            : ["no-epic", "No epic", "1"]
          : [card.priorityId, card.priorityName, card.priorityRank];
    if (!groups.has(id)) groups.set(id, { id, label, cards: [], order });
    groups.get(id)!.cards.push(card);
  }
  return [...groups.values()].sort((a, b) =>
    typeof a.order === "number" && typeof b.order === "number"
      ? a.order - b.order
      : lanes === "epic"
        ? // Rank keys compare byte by byte (Phase 7 D15).
          String(a.order) < String(b.order)
          ? -1
          : String(a.order) > String(b.order)
            ? 1
            : 0
        : String(a.order).localeCompare(String(b.order)),
  );
}

/** Cards in their new place, before the server confirms it. */
function placed(cards: Card[], card: Card, columnId: string, position: Position): Card[] {
  const rest = cards.filter((c) => c.id !== card.id);
  const moved = { ...card, columnId };
  let at: number;
  if (position && "beforeItemId" in position) at = rest.findIndex((c) => c.id === position.beforeItemId);
  else if (position) at = rest.findIndex((c) => c.id === position.afterItemId) + 1;
  else {
    const last = rest.map((c) => c.columnId).lastIndexOf(columnId);
    at = last === -1 ? rest.length : last + 1;
  }
  if (at < 0) at = rest.length;
  return [...rest.slice(0, at), moved, ...rest.slice(at)];
}

/** A card read again after a live update, put where its column's order says (Phase 8 D23). */
function patched(cards: Card[], itemId: string, card: Card | null): Card[] {
  const rest = cards.filter((c) => c.id !== itemId);
  if (!card) return rest;
  const column = rest.filter((c) => c.columnId === card.columnId);
  const before = column[card.position - 1];
  if (before) {
    const at = rest.indexOf(before);
    return [...rest.slice(0, at), card, ...rest.slice(at)];
  }
  const last = column.at(-1);
  if (!last) return [...rest, card];
  const at = rest.indexOf(last) + 1;
  return [...rest.slice(0, at), card, ...rest.slice(at)];
}

/**
 * A project's board (area 4): columns of cards the reader can view, swimlanes and quick filters in
 * the address, Kanban limits marked in words, dragging between columns and within them, and a menu
 * on every card that does the same without dragging (4.8, D13). Each move is checked on the server
 * by the workflow (4.2); a refused card goes back with the reason.
 */
export function BoardView({ board, view }: { board: BoardData; view: View }) {
  const router = useRouter();
  const pathname = usePathname();
  const wide = useWide();
  const [cards, setCards] = useState(board.cards);
  const [counts, setCounts] = useState(board.columns);
  const [progress, setProgress] = useState(board.epicProgress);
  const [shown, setShown] = useState(board.cards);
  // A new read of the board (a refresh or a live update) replaces what is shown.
  if (shown !== board.cards) {
    setShown(board.cards);
    setCards(board.cards);
    setCounts(board.columns);
    setProgress(board.epicProgress);
  }
  const [message, setMessage] = useState<string | null>(null);
  const [said, setSaid] = useState("");
  const [choosing, setChoosing] = useState<{
    card: Card;
    column: Column;
    position: Position;
    targets: Column["statuses"];
  } | null>(null);
  const [dragging, setDragging] = useState<Card | null>(null);
  const [phoneColumn, setPhoneColumn] = useState(board.columns[0]?.id ?? "");
  const permissions = useMemo(() => new Set<ProjectPermission>(board.permissions), [board.permissions]);
  const mayRank = permissions.has("items.edit");
  const mayMove = permissions.has("items.transition");
  const columnById = useMemo(() => new Map(counts.map((c) => [c.id, c])), [counts]);
  const statusById = useMemo(() => new Map(board.statuses.map((s) => [s.id, s])), [board.statuses]);
  const keyOf = (id: string | number) => cards.find((c) => c.id === id)?.key ?? "";

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor),
  );

  const address = (change: Partial<View>) => {
    const next = { ...view, ...change };
    const params = new URLSearchParams();
    if (next.lanes !== "none") params.set("lanes", next.lanes);
    if (next.filters.length > 0) params.set("filter", next.filters.join(","));
    if (next.saved.length > 0) params.set("saved", next.saved.join(","));
    if (next.cards > board.cardsPerColumn || change.cards) params.set("cards", String(next.cards));
    const query = params.toString();
    return query ? `${pathname}?${query}` : pathname;
  };

  /** Another person's change to one item: read just that card again (D23). */
  const onItem = async (itemId: string): Promise<boolean> => {
    const result = await getBoardCardAction({
      projectKey: board.project.key,
      itemId,
      view: { filter: view.filters.join(","), saved: view.saved.join(","), cards: String(view.cards) },
    });
    if (!result.ok) return false;
    const { card, columns, epicProgress } = result.value;
    const byId = new Map(columns.map((column) => [column.id, column]));
    setCounts((current) => current.map((column) => ({ ...column, ...byId.get(column.id) })));
    setProgress((current) => ({ ...current, ...epicProgress }));
    setCards((current) => patched(current, itemId, card));
    return true;
  };

  const send = async (card: Card, column: Column, toStatusId: string | null, position: Position) => {
    const before = cards;
    setCards(placed(cards, card, column.id, position));
    setMessage(null);
    const result = await moveCardAction({
      itemId: card.id,
      shownStatusId: card.statusId,
      toStatusId,
      position,
      requestKey: newRequestKey(),
    });
    if (!result.ok || result.value.outcome === "refused") {
      setCards(before);
      const text = result.ok ? (result.value.outcome === "refused" ? result.value.message : "") : result.message;
      setMessage(`${card.key} wasn't moved. ${text}`);
      if (!result.ok || (result.value.outcome === "refused" && result.value.reload)) router.refresh();
      return;
    }
    const status = toStatusId ? statusById.get(toStatusId)?.name : null;
    setSaid(status ? `${card.key} moved to ${status}.` : `${card.key} moved.`);
    router.refresh();
  };

  /**
   * A drop or a menu choice: which status in the column, then the move (D11). The menu names the
   * status itself.
   */
  const move = (card: Card, column: Column, position: Position, statusId?: string) => {
    setChoosing(null);
    if (statusId) {
      void send(card, column, statusId, null);
      return;
    }
    if (column.id === card.columnId) {
      if (position && mayRank) void send(card, column, null, position);
      return;
    }
    if (!mayMove) {
      setMessage(`${card.key} wasn't moved. You can't change the status of items in this project.`);
      return;
    }
    if (column.statuses.length === 0) {
      setMessage(`${card.key} wasn't moved. ${column.name} holds no statuses yet.`);
      return;
    }
    const targets = dropTargets(column.statuses, card.statusId, board.transitions, permissions);
    const where = mayRank ? position : null;
    if (targets.length > 1) {
      setChoosing({ card, column, position: where, targets });
      return;
    }
    // With none allowed, the server says why, as it would on the item screen.
    void send(card, column, (targets[0] ?? column.statuses[0]).id, where);
  };

  const collision: CollisionDetection = (args) => {
    const within = pointerWithin(args);
    const hits = within.length > 0 ? within : rectIntersection(args);
    const onCard = hits.find((hit) => String(hit.id).startsWith("card:") && hit.id !== `card:${args.active.id}`);
    if (onCard) return [onCard];
    return hits.filter((hit) => String(hit.id).startsWith("column:")).slice(0, 1);
  };

  const onDragStart = (event: DragStartEvent) => {
    setDragging(cards.find((c) => c.id === event.active.id) ?? null);
  };

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    setDragging(null);
    const card = cards.find((c) => c.id === active.id);
    if (!card || !over) return;
    const id = String(over.id);
    if (id.startsWith("card:")) {
      const target = cards.find((c) => c.id === id.slice(5));
      const column = target && columnById.get(target.columnId);
      if (!target || !column) return;
      const dragged = active.rect.current.translated;
      const below = dragged ? dragged.top + dragged.height / 2 > over.rect.top + over.rect.height / 2 : false;
      move(card, column, below ? { afterItemId: target.id } : { beforeItemId: target.id });
      return;
    }
    const column = columnById.get(id.split(":")[2]);
    if (!column) return;
    const last = cards.filter((c) => c.columnId === column.id && c.id !== card.id).at(-1);
    move(card, column, last ? { afterItemId: last.id } : null);
  };

  const announcements: Announcements = {
    onDragStart: ({ active }) => `Picked up ${keyOf(active.id)}.`,
    onDragOver: ({ active, over }) =>
      over ? `${keyOf(active.id)} is over ${describeTarget(String(over.id))}.` : `${keyOf(active.id)} is over no column.`,
    onDragEnd: ({ active, over }) =>
      over ? `${keyOf(active.id)} dropped on ${describeTarget(String(over.id))}.` : `${keyOf(active.id)} put back.`,
    onDragCancel: ({ active }) => `Moving ${keyOf(active.id)} was cancelled.`,
  };
  const describeTarget = (id: string) => {
    if (id.startsWith("card:")) return keyOf(id.slice(5));
    return columnById.get(id.split(":")[2])?.name ?? "a column";
  };

  const lanes = lanesOf(cards, view.lanes);
  const columns = wide ? counts : counts.filter((c) => c.id === phoneColumn);
  const more = counts.some(
    (column) => column.matching > cards.filter((c) => c.columnId === column.id).length,
  );
  const selectId = useId();
  const columnPickerId = useId();
  // dnd-kit's own counter differs between the server and the browser; a stable ID avoids a mismatch.
  const dndId = useId();
  const due = today();

  const content = (
    <div className="space-y-6">
      {lanes.map((lane) => (
        <section key={lane.id} aria-labelledby={lane.label === null ? undefined : `lane-${lane.id}`}>
          {lane.label !== null && (
            <h2 id={`lane-${lane.id}`} className="mb-2 flex items-center gap-2 text-sm font-semibold">
              {view.lanes === "assignee" && lane.id !== "unassigned" && <Avatar name={lane.label} size={22} />}
              {lane.label}
              <span className="font-normal text-muted">
                {lane.cards.length === 1 ? "1 card" : `${lane.cards.length} cards`}
              </span>
              {view.lanes === "epic" && progress[lane.id] && (
                <ProgressBar progress={progress[lane.id]} unit={board.project.estimateUnit} words="hidden" />
              )}
            </h2>
          )}
          <div className="flex gap-3">
            {columns.map((column) => (
              <BoardColumn
                key={column.id}
                laneId={lane.id}
                column={column}
                heading={lane.label === null ? "h2" : "h3"}
                showHeader={lane.label === null || lane === lanes[0]}
                cards={lane.cards.filter((c) => c.columnId === column.id)}
                filtered={view.filters.length > 0 || view.saved.length > 0}
                kanban={board.board.kind === "kanban"}
                wide={wide}
                renderCard={(card, index, list) => (
                  <BoardCard
                    key={card.id}
                    card={card}
                    draggable={wide && (mayMove || mayRank)}
                    overdue={card.dueDate !== null && card.dueDate < due}
                    unit={board.project.estimateUnit}
                    menu={
                      <CardMenu
                        card={card}
                        board={board}
                        columns={counts}
                        mayRank={mayRank}
                        index={index}
                        list={list}
                        onMove={move}
                      />
                    }
                  />
                )}
              />
            ))}
          </div>
        </section>
      ))}
    </div>
  );

  return (
    <div>
      <LiveRefresh topic={{ project: board.project.id }} onItem={onItem} />
      <div className="mb-4 flex flex-wrap items-end gap-x-6 gap-y-3">
        <div>
          <label htmlFor={selectId} className="mb-1 block text-sm font-medium">
            Swimlanes
          </label>
          <select
            id={selectId}
            value={view.lanes}
            onChange={(event) => router.replace(address({ lanes: event.target.value as Swimlane }))}
            className={`py-1 text-sm ${inputClass}`}
          >
            {SWIMLANES.map((lane) => (
              <option key={lane} value={lane}>
                {SWIMLANE_LABELS[lane]}
              </option>
            ))}
          </select>
        </div>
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
                    address({
                      filters: on ? view.filters.filter((f) => f !== filter) : [...view.filters, filter],
                    }),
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
            filters={board.quickFilters}
            chosen={view.saved}
            onChange={(saved) => router.replace(address({ saved }))}
          />
        </div>
        {!wide && board.columns.length > 0 && (
          <div>
            <label htmlFor={columnPickerId} className="mb-1 block text-sm font-medium">
              Column
            </label>
            <select
              id={columnPickerId}
              value={phoneColumn}
              onChange={(event) => setPhoneColumn(event.target.value)}
              className={`py-1 text-sm ${inputClass}`}
            >
              {counts.map((column) => (
                <option key={column.id} value={column.id}>
                  {column.name} ({column.count})
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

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
      {choosing && (
        <StatusChoice
          choice={choosing}
          onPick={(statusId) => {
            setChoosing(null);
            void send(choosing.card, choosing.column, statusId, choosing.position);
          }}
          onCancel={() => setChoosing(null)}
        />
      )}

      {board.columns.length === 0 ? (
        <p className="text-sm text-muted">This board has no columns. An administrator can add them in the board settings.</p>
      ) : (
        <div className="relative overflow-x-auto pb-2" tabIndex={0} role="region" aria-label="Board columns">
          {wide ? (
            <DndContext
              id={dndId}
              sensors={sensors}
              collisionDetection={collision}
              onDragStart={onDragStart}
              onDragEnd={onDragEnd}
              onDragCancel={() => setDragging(null)}
              accessibility={{
                announcements,
                screenReaderInstructions: {
                  draggable:
                    "To move a card, press space or enter, use the arrow keys, then press space or enter to drop it, or escape to cancel. Each card's menu also moves it.",
                },
              }}
            >
              {content}
              <DragOverlay>
                {dragging && (
                  <div className="w-72 rotate-1 rounded-md border border-accent bg-raised p-2 text-sm shadow-lg">
                    <span className="font-semibold">{dragging.key}</span> {dragging.summary}
                  </div>
                )}
              </DragOverlay>
            </DndContext>
          ) : (
            content
          )}
        </div>
      )}
      {more && board.cardsPerColumn < MAX_CARDS_PER_COLUMN && (
        <p className="mt-3 text-sm">
          <Link className="text-link" href={address({ cards: board.cardsPerColumn + 100 })}>
            Show more cards
          </Link>
        </p>
      )}
    </div>
  );
}

function BoardColumn({
  laneId,
  column,
  heading: Heading,
  showHeader,
  cards,
  filtered,
  kanban,
  wide,
  renderCard,
}: {
  laneId: string;
  column: Column;
  heading: "h2" | "h3";
  showHeader: boolean;
  cards: Card[];
  filtered: boolean;
  kanban: boolean;
  wide: boolean;
  renderCard: (card: Card, index: number, list: Card[]) => ReactNode;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: `column:${laneId}:${column.id}`, disabled: !wide });
  const over = kanban && overLimit(column.count, column.limit);
  const headingId = `col-${laneId}-${column.id}`;
  return (
    <section
      ref={setNodeRef}
      aria-labelledby={headingId}
      className={`flex w-full min-w-0 shrink-0 flex-col rounded-lg border p-2 sm:w-72 ${
        over ? "border-warning bg-warning-soft" : "border-line bg-sidebar"
      } ${isOver ? "outline-2 outline-accent" : ""}`}
    >
      <div className={showHeader ? "mb-2 px-1" : "sr-only"}>
        <Heading id={headingId} className="flex flex-wrap items-center gap-x-2 text-sm font-semibold">
          <span className="break-words">{column.name}</span>
          <span className="font-normal text-muted">
            {column.limit !== null && kanban ? `${column.count} of ${column.limit}` : column.count}
            <span className="sr-only">{column.count === 1 ? " card" : " cards"}</span>
          </span>
          {over && <span className="text-xs font-semibold text-warning">Over limit</span>}
        </Heading>
        {filtered && (
          <p className="text-xs text-muted">{column.matching} match the filters</p>
        )}
      </div>
      <ul className="flex min-h-12 flex-col gap-2">
        {cards.map((card, index) => renderCard(card, index, cards))}
      </ul>
    </section>
  );
}

function BoardCard({
  card,
  draggable,
  overdue,
  unit,
  menu,
}: {
  card: Card;
  draggable: boolean;
  overdue: boolean;
  unit: EstimateUnit;
  menu: ReactNode;
}) {
  const {
    setNodeRef: setDragNode,
    setActivatorNodeRef,
    listeners,
    attributes,
    isDragging,
  } = useDraggable({ id: card.id, disabled: !draggable });
  const { setNodeRef: setDropNode, isOver } = useDroppable({ id: `card:${card.id}`, disabled: !draggable });
  return (
    <li
      ref={(node) => {
        setDragNode(node);
        setDropNode(node);
      }}
      data-testid="card"
      data-key={card.key}
      className={`rounded-md border bg-raised p-2 text-sm ${isDragging ? "opacity-40" : ""} ${
        isOver && !isDragging ? "border-accent" : "border-line"
      }`}
    >
      <div className="flex items-start gap-1">
        {draggable && (
          <button
            type="button"
            ref={setActivatorNodeRef}
            {...listeners}
            {...attributes}
            aria-label={`Drag ${card.key}`}
            className="-ml-1 inline-flex min-h-6 min-w-6 shrink-0 cursor-grab items-center justify-center rounded text-muted hover:bg-hover"
          >
            <GripVertical aria-hidden size={16} />
          </button>
        )}
        <Link href={`/items/${card.key}`} className="line-clamp-2 min-w-0 flex-1 break-words hover:text-accent">
          {card.summary}
        </Link>
        {menu}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
        <TypeIcon icon={card.typeIcon} name={card.typeName} />
        <Link href={`/items/${card.key}`} className="text-link">
          {card.key}
        </Link>
        {card.parentKey && <span className="text-muted">in {card.parentKey}</span>}
        {card.epic && <EpicChip epic={card.epic} />}
        <PriorityLabel rank={card.priorityRank} name={card.priorityName} />
        {card.estimate !== null && (
          <span className="rounded-full bg-sidebar px-1.5 font-medium" title="Estimate">
            {formatEstimate(card.estimate, unit)}
          </span>
        )}
        {card.dueDate && (
          <span className={overdue ? "font-semibold text-danger" : "text-muted"}>
            {overdue ? "Overdue: " : "Due "}
            {formatDay(card.dueDate)}
          </span>
        )}
        <span className="ml-auto inline-flex items-center gap-1">
          {card.assigneeName ? (
            <>
              <Avatar name={card.assigneeName} size={22} />
              <span className="sr-only">Assigned to {card.assigneeName}</span>
            </>
          ) : (
            <span className="text-muted">Unassigned</span>
          )}
        </span>
      </div>
      {card.fields.length > 0 && (
        <dl className="mt-2 space-y-0.5 text-xs" data-testid="card-fields">
          {card.fields.map((field) => (
            <div key={field.id} className="flex min-w-0 gap-1">
              <dt className="shrink-0 text-muted">{field.name}:</dt>
              <dd className="min-w-0 truncate">
                <CardFieldValue field={field} />
              </dd>
            </div>
          ))}
        </dl>
      )}
    </li>
  );
}

/** A chosen custom field on a card, on one line (Phase 10 D16). */
function CardFieldValue({ field }: { field: Card["fields"][number] }) {
  if (field.type === "person" || field.type === "people") {
    return (
      <span className="inline-flex items-center gap-0.5">
        {field.people.map((name, index) => (
          <Avatar key={`${name}-${index}`} name={name} size={18} />
        ))}
        <span className="sr-only">{field.text}</span>
      </span>
    );
  }
  if (field.type === "single-choice" || field.type === "multiple-choice") {
    return <span className="rounded bg-hover px-1 font-medium">{field.text}</span>;
  }
  if (field.type === "date") return <>{formatDay(field.text)}</>;
  if (field.type === "date-time") return <LocalTime value={field.text} />;
  return <>{field.text}</>;
}

/** The same moves as dragging, without dragging (4.8, D13). */
function CardMenu({
  card,
  board,
  columns,
  mayRank,
  index,
  list,
  onMove,
}: {
  card: Card;
  board: BoardData;
  columns: Column[];
  mayRank: boolean;
  index: number;
  list: Card[];
  onMove: (card: Card, column: Column, position: Position, statusId?: string) => void;
}) {
  const permissions = new Set(board.permissions);
  const status = board.statuses.find((s) => s.id === card.statusId);
  const columnOf = new Map(columns.flatMap((column) => column.statuses.map((s) => [s.id, column] as const)));
  const moves = permissions.has("items.transition")
    ? transitionsFrom(board.transitions, card.statusId)
        .filter((t) => !t.permission || permissions.has(t.permission))
        .flatMap((t) => {
          const to = board.statuses.find((s) => s.id === t.toStatusId);
          return to ? [{ to, label: transitionLabel(t.name, to.name), missing: missingFields(t.requiredFields, {
            assigneeUserId: card.assigneeId,
            dueDate: card.dueDate,
            labels: card.hasLabels ? ["set"] : [],
            hasDescription: card.hasDescription,
          }) }] : [];
        })
        .sort((a, b) => a.to.position - b.to.position)
    : [];
  const here = columns.find((c) => c.id === card.columnId)!;
  const ranks: { label: string; position: Position }[] = [];
  if (mayRank && index > 0) {
    ranks.push({ label: "To the top", position: { beforeItemId: list[0].id } });
    ranks.push({ label: "Move up", position: { beforeItemId: list[index - 1].id } });
  }
  if (mayRank && index < list.length - 1) {
    ranks.push({ label: "Move down", position: { afterItemId: list[index + 1].id } });
    ranks.push({ label: "To the bottom", position: { afterItemId: list[list.length - 1].id } });
  }
  if (moves.length === 0 && ranks.length === 0) return null;

  return (
    <Menu
      label={`Move ${card.key}${status ? `, now ${status.name}` : ""}`}
      buttonClassName="inline-flex min-h-6 min-w-6 items-center justify-center rounded text-muted hover:bg-hover"
      button={<ChevronDown aria-hidden size={16} />}
    >
      {moves.length > 0 && (
        <>
          <MenuHeading>Move to</MenuHeading>
          <ul>
            {moves.map((move) => {
              const column = columnOf.get(move.to.id);
              return (
                <li key={move.to.id}>
                  <button
                    type="button"
                    disabled={move.missing.length > 0}
                    onClick={() => onMove(card, column ?? { ...here, id: "" }, null, move.to.id)}
                    className="flex w-full flex-col items-start gap-1 rounded-md px-3 py-2 text-left text-sm hover:bg-hover disabled:cursor-not-allowed disabled:hover:bg-transparent"
                  >
                    <span className="flex flex-wrap items-center gap-2">
                      <span className={move.missing.length > 0 ? "text-muted" : undefined}>{move.label}</span>
                      <StatusLozenge name={move.to.name} category={move.to.category} />
                    </span>
                    {!column && <span className="text-xs text-muted">Not on the board</span>}
                    {move.missing.length > 0 && (
                      <span className="text-xs text-muted">
                        Needs {move.missing.map((field) => REQUIRABLE_FIELD_LABELS[field].toLowerCase()).join(", ")}
                      </span>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      )}
      {moves.length > 0 && ranks.length > 0 && <MenuDivider />}
      {ranks.length > 0 && (
        <ul>
          {ranks.map((choice) => (
            <li key={choice.label}>
              <button
                type="button"
                onClick={() => onMove(card, here, choice.position)}
                className="w-full rounded-md px-3 py-2 text-left text-sm hover:bg-hover"
              >
                {choice.label}
              </button>
            </li>
          ))}
        </ul>
      )}
    </Menu>
  );
}

/** When a column holds several statuses the card may enter, the person picks one (D11). */
function StatusChoice({
  choice,
  onPick,
  onCancel,
}: {
  choice: { card: Card; column: Column; targets: Column["statuses"] };
  onPick: (statusId: string) => void;
  onCancel: () => void;
}) {
  const headingId = useId();
  useEffect(() => {
    document.getElementById(`${headingId}-first`)?.focus();
  }, [headingId]);
  return (
    <div role="group" aria-labelledby={headingId} className="mb-3 rounded-md border border-line bg-raised p-3">
      <p id={headingId} className="mb-2 text-sm font-medium">
        Move {choice.card.key} to which status in {choice.column.name}?
      </p>
      <div className="flex flex-wrap gap-2">
        {choice.targets.map((status, index) => (
          <button
            key={status.id}
            id={index === 0 ? `${headingId}-first` : undefined}
            type="button"
            onClick={() => onPick(status.id)}
            className={buttonClass("secondary")}
          >
            {status.name}
          </button>
        ))}
        <button type="button" onClick={onCancel} className={buttonClass("secondary")}>
          Cancel
        </button>
      </div>
    </div>
  );
}
