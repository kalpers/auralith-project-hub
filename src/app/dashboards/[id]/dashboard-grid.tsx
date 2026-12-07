"use client";

import {
  DndContext,
  PointerSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, GripVertical, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";

import { buttonClass } from "@/components/button-kinds";
import type { AnyGadget, GadgetType } from "@/modules/dashboards/dashboard-rules";

import { moveGadgetCall, removeGadgetCall } from "../actions";
import { GadgetDialog, type GadgetOptions } from "./gadget-dialog";

export type GridGadget = {
  id: string;
  column: number;
  position: number;
  type: GadgetType;
  title: string;
  /** The owner's settings, for the settings dialog. */
  gadget: AnyGadget | null;
  body: ReactNode;
};

const COLUMNS: Record<number, string> = { 1: "", 2: "lg:grid-cols-2", 3: "lg:grid-cols-3" };
const iconButton =
  "inline-flex min-h-8 min-w-8 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-fg disabled:opacity-40";

/**
 * A dashboard's gadgets in its columns (D16). In edit mode the owner moves a gadget by dragging its
 * handle or with its Move buttons, which keyboard users reach in order; each change is saved at once.
 */
export function DashboardGrid({
  dashboardId,
  version,
  layout,
  gadgets,
  editing,
  options,
}: {
  dashboardId: string;
  version: number;
  layout: number;
  gadgets: GridGadget[];
  editing: boolean;
  options: GadgetOptions | null;
}) {
  const router = useRouter();
  const [said, setSaid] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));
  const columns = Array.from({ length: layout }, (_, column) =>
    gadgets.filter((gadget) => gadget.column === column).sort((a, b) => a.position - b.position),
  );

  const move = async (gadget: GridGadget, column: number, index: number, words: string) => {
    if (busy) return;
    setBusy(true);
    setError("");
    const result = await moveGadgetCall({ dashboardId, gadgetId: gadget.id, column, index, version });
    setBusy(false);
    if (!result.ok) {
      setError(`${gadget.title} wasn't moved. ${result.message}`);
      router.refresh();
      return;
    }
    setSaid(`${gadget.title} moved ${words}.`);
    router.refresh();
  };

  const remove = async (gadget: GridGadget) => {
    setBusy(true);
    setError("");
    const result = await removeGadgetCall({ dashboardId, gadgetId: gadget.id, version });
    setBusy(false);
    if (!result.ok) {
      setError(`${gadget.title} wasn't removed. ${result.message}`);
      return;
    }
    setSaid(`${gadget.title} removed.`);
    router.refresh();
  };

  const onDragEnd = (event: DragEndEvent) => {
    const gadget = gadgets.find((candidate) => candidate.id === event.active.id);
    const over = event.over?.id;
    if (!gadget || typeof over !== "string") return;
    if (over.startsWith("column:")) {
      const column = Number(over.slice("column:".length));
      const others = columns[column].filter((candidate) => candidate.id !== gadget.id);
      void move(gadget, column, others.length, `to the end of column ${column + 1}`);
      return;
    }
    const target = gadgets.find((candidate) => `gadget:${candidate.id}` === over);
    if (!target || target.id === gadget.id) return;
    const others = columns[target.column].filter((candidate) => candidate.id !== gadget.id);
    void move(gadget, target.column, others.indexOf(target), `before ${target.title}`);
  };

  const grid = (
    <div className={`grid grid-cols-1 items-start gap-4 ${COLUMNS[layout] ?? ""}`}>
      {columns.map((list, column) => (
        <Column key={column} column={column} editing={editing} count={layout}>
          {list.map((gadget, index) => (
            <Card key={gadget.id} gadget={gadget} editing={editing}>
              {editing && (
                <div className="flex flex-wrap items-center gap-0.5" role="group" aria-label={`Change ${gadget.title}`}>
                  {options && gadget.gadget && (
                    <GadgetDialog
                      dashboardId={dashboardId}
                      version={version}
                      options={options}
                      editing={{ gadgetId: gadget.id, gadget: gadget.gadget }}
                      trigger={{ gadgetTitle: gadget.title }}
                    />
                  )}
                  <button
                    type="button"
                    className={iconButton}
                    disabled={busy || index === 0}
                    aria-label={`Move ${gadget.title} up`}
                    onClick={() => void move(gadget, column, index - 1, "up")}
                  >
                    <ArrowUp aria-hidden size={16} />
                  </button>
                  <button
                    type="button"
                    className={iconButton}
                    disabled={busy || index === list.length - 1}
                    aria-label={`Move ${gadget.title} down`}
                    onClick={() => void move(gadget, column, index + 1, "down")}
                  >
                    <ArrowDown aria-hidden size={16} />
                  </button>
                  {layout > 1 && (
                    <>
                      <button
                        type="button"
                        className={iconButton}
                        disabled={busy || column === 0}
                        aria-label={`Move ${gadget.title} to the column on the left`}
                        onClick={() =>
                          void move(gadget, column - 1, Math.min(index, columns[column - 1]?.length ?? 0), "left")
                        }
                      >
                        <ArrowLeft aria-hidden size={16} />
                      </button>
                      <button
                        type="button"
                        className={iconButton}
                        disabled={busy || column === layout - 1}
                        aria-label={`Move ${gadget.title} to the column on the right`}
                        onClick={() =>
                          void move(gadget, column + 1, Math.min(index, columns[column + 1]?.length ?? 0), "right")
                        }
                      >
                        <ArrowRight aria-hidden size={16} />
                      </button>
                    </>
                  )}
                  <RemoveButton title={gadget.title} disabled={busy} onRemove={() => void remove(gadget)} />
                </div>
              )}
            </Card>
          ))}
        </Column>
      ))}
    </div>
  );

  return (
    <>
      <div aria-live="polite" className="sr-only">
        {said}
      </div>
      {error && (
        <p role="alert" className="mb-3 rounded-md border-l-4 border-danger bg-danger-soft px-3 py-2 text-sm">
          {error}
        </p>
      )}
      {editing ? (
        <DndContext sensors={sensors} onDragEnd={onDragEnd}>
          {grid}
        </DndContext>
      ) : (
        grid
      )}
    </>
  );
}

function Column({ column, editing, count, children }: { column: number; editing: boolean; count: number; children: ReactNode }) {
  const { setNodeRef, isOver } = useDroppable({ id: `column:${column}`, disabled: !editing });
  return (
    <div
      ref={editing ? setNodeRef : undefined}
      aria-label={count > 1 ? `Column ${column + 1}` : undefined}
      role={count > 1 ? "group" : undefined}
      className={`flex min-w-0 flex-col gap-4 ${editing ? `min-h-24 rounded-lg border border-dashed p-2 ${isOver ? "border-accent" : "border-line"}` : ""}`}
    >
      {children}
    </div>
  );
}

function Card({ gadget, editing, children }: { gadget: GridGadget; editing: boolean; children: ReactNode }) {
  const drag = useDraggable({ id: gadget.id, disabled: !editing });
  const drop = useDroppable({ id: `gadget:${gadget.id}`, disabled: !editing });
  const style = drag.transform ? { transform: `translate(${drag.transform.x}px, ${drag.transform.y}px)` } : undefined;
  const headingId = `gadget-${gadget.id}`;
  return (
    <section
      ref={(node) => {
        drag.setNodeRef(node);
        drop.setNodeRef(node);
      }}
      style={style}
      aria-labelledby={headingId}
      data-gadget={gadget.type}
      className={`min-w-0 rounded-lg border bg-raised p-3 ${drop.isOver && !drag.isDragging ? "border-accent" : "border-line"} ${drag.isDragging ? "relative z-10 shadow-lg" : ""}`}
    >
      <div className="mb-2 flex flex-wrap items-start justify-between gap-2">
        <h2 id={headingId} className="flex min-w-0 items-center gap-1 text-base font-semibold break-words">
          {editing && (
            // Keyboard users move gadgets with the Move buttons, so the handle is for pointers only.
            <span {...drag.listeners} aria-hidden className="cursor-grab touch-none text-muted">
              <GripVertical size={16} />
            </span>
          )}
          {gadget.title}
        </h2>
        {children}
      </div>
      {gadget.body}
    </section>
  );
}

function RemoveButton({ title, disabled, onRemove }: { title: string; disabled: boolean; onRemove: () => void }) {
  const [asking, setAsking] = useState(false);
  if (!asking) {
    return (
      <button type="button" className={iconButton} disabled={disabled} aria-label={`Remove ${title}`} onClick={() => setAsking(true)}>
        <Trash2 aria-hidden size={16} />
      </button>
    );
  }
  return (
    <span className="flex items-center gap-1 text-sm">
      <span>Remove?</span>
      <button type="button" className={buttonClass("danger", "min-h-8 px-2 py-1 text-sm")} onClick={onRemove} disabled={disabled}>
        Remove<span className="sr-only"> {title}</span>
      </button>
      <button type="button" className={buttonClass("secondary", "min-h-8 px-2 py-1 text-sm")} onClick={() => setAsking(false)} autoFocus>
        Keep
      </button>
    </span>
  );
}
