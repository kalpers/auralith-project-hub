"use client";

import { ArrowLeft, ArrowRight, Plus, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";

import { saveBoardSettingsAction } from "@/app/projects/board-actions";
import {
  DEFAULT_HIDE_DONE_DAYS,
  describeBoardProblem,
  MAX_CARD_LIMIT,
  MAX_COLUMN_NAME,
  MAX_COLUMNS,
  validateBoard,
  type BoardKind,
  type BoardSettings,
} from "@/modules/boards/board-rules";
import type { StatusCategory } from "@/modules/workflows/workflow-rules";

import { buttonClass, inputClass } from "./fields";
import { StatusLozenge } from "./status-lozenge";

type Column = { id: string; name: string; limit: string };
type Status = { id: string; name: string; category: StatusCategory };
type Message = { kind: "error" | "success"; text: string } | null;

const OFF = "off";
const DAY_CHOICES = [1, 3, 7, 14, 30, 60, 90, 180, 365];

/**
 * A board's settings, for people who administer the project (D5 to D7): columns in order with names
 * and, on Kanban boards, limits; which column each status is in, or none; and when Done items leave
 * a Kanban board. Checked as you edit with the server's own rules, and saved together.
 */
export function BoardSettingsEditor({
  projectId,
  kind,
  version,
  columns: initialColumns,
  statuses,
  hideDoneAfterDays: initialDays,
  backlogEnabled: initialBacklog,
}: {
  projectId: string;
  kind: BoardKind;
  version: number;
  columns: { id: string; name: string; limit: number | null; statusIds: string[] }[];
  statuses: Status[];
  hideDoneAfterDays: number | null;
  backlogEnabled: boolean;
}) {
  const router = useRouter();
  const fromServer = () => ({
    columns: initialColumns.map((c) => ({ id: c.id, name: c.name, limit: c.limit === null ? "" : String(c.limit) })),
    placed: Object.fromEntries(
      statuses.map((s) => [s.id, initialColumns.find((c) => c.statusIds.includes(s.id))?.id ?? OFF]),
    ) as Record<string, string>,
  });
  const [columns, setColumns] = useState<Column[]>(() => fromServer().columns);
  const [placed, setPlaced] = useState<Record<string, string>>(() => fromServer().placed);
  const [days, setDays] = useState<number | null>(initialDays);
  const [backlog, setBacklog] = useState(initialBacklog);
  const [added, setAdded] = useState(0);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<Message>(null);
  // After a save the server sends a new version with real IDs for new columns: start from it,
  // keeping the message. A version this editor didn't save means someone else changed the board.
  const [shownVersion, setShownVersion] = useState(version);
  const [savedVersion, setSavedVersion] = useState<number | null>(null);
  const [baseVersion, setBaseVersion] = useState(version);
  if (shownVersion !== version) {
    setShownVersion(version);
    if (version === savedVersion) {
      const fresh = fromServer();
      setColumns(fresh.columns);
      setPlaced(fresh.placed);
      setDays(initialDays);
      setBacklog(initialBacklog);
      setBaseVersion(version);
    } else {
      setMessage({
        kind: "error",
        text: "Someone else changed this board. Your edits are kept here, but saving them will be refused: reload to start from the latest version.",
      });
    }
  }
  const daysId = useId();
  const kanban = kind === "kanban";

  const settings: BoardSettings = {
    columns: columns.map((column) => ({
      id: column.id,
      name: column.name,
      limit: column.limit.trim() === "" ? null : Number(column.limit),
      statusIds: statuses.filter((s) => placed[s.id] === column.id).map((s) => s.id),
    })),
    hideDoneAfterDays: kanban ? days : null,
    backlogEnabled: kanban && backlog,
  };
  const problems = validateBoard(settings, kind, statuses.map((s) => s.id));

  const change = (index: number, patch: Partial<Column>) =>
    setColumns(columns.map((column, i) => (i === index ? { ...column, ...patch } : column)));
  const swap = (index: number, other: number) => {
    const next = [...columns];
    [next[index], next[other]] = [next[other], next[index]];
    setColumns(next);
  };
  const remove = (index: number) => {
    const id = columns[index].id;
    setColumns(columns.filter((_, i) => i !== index));
    setPlaced(Object.fromEntries(Object.entries(placed).map(([s, c]) => [s, c === id ? OFF : c])));
  };
  const add = () => {
    const id = `new-${added + 1}`;
    setAdded(added + 1);
    setColumns([...columns, { id, name: "", limit: "" }]);
  };

  const save = async () => {
    setPending(true);
    setMessage(null);
    try {
      const result = await saveBoardSettingsAction({ projectId, version: baseVersion, settings });
      if (!result.ok) {
        setMessage({ kind: "error", text: result.message || "The board wasn't saved." });
        return;
      }
      setSavedVersion(result.value.version);
      setMessage({ kind: "success", text: "The board is saved. Open boards show the change now." });
      router.refresh();
    } finally {
      setPending(false);
    }
  };

  const off = statuses.filter((s) => placed[s.id] === OFF);
  const days_ = days === null ? "all" : String(days);
  const dayChoices = days !== null && !DAY_CHOICES.includes(days) ? [...DAY_CHOICES, days].sort((a, b) => a - b) : DAY_CHOICES;

  return (
    <div className="space-y-8">
      <section aria-labelledby="board-columns">
        <h3 id="board-columns" className="mb-1 font-semibold">
          Columns
        </h3>
        <p className="mb-3 text-sm text-muted">
          Left to right, up to {MAX_COLUMNS}.{" "}
          {kanban && `A column over its limit is marked on the board, but cards can still move into it.`}
        </p>
        <ol className="space-y-2">
          {columns.map((column, index) => (
            <li key={column.id} className="flex flex-wrap items-end gap-2 rounded-md border border-line p-2">
              <label className="min-w-40 flex-1 text-sm">
                <span className="mb-1 block font-medium">Column {index + 1} name</span>
                <input
                  value={column.name}
                  maxLength={MAX_COLUMN_NAME}
                  onChange={(event) => change(index, { name: event.target.value })}
                  className={`py-1 ${inputClass}`}
                />
              </label>
              {kanban && (
                <label className="w-28 text-sm">
                  <span className="mb-1 block font-medium">Limit</span>
                  <input
                    inputMode="numeric"
                    value={column.limit}
                    placeholder="None"
                    onChange={(event) => change(index, { limit: event.target.value.replace(/[^\d]/g, "") })}
                    className={`py-1 ${inputClass}`}
                  />
                </label>
              )}
              <div className="flex gap-1">
                <button
                  type="button"
                  disabled={index === 0}
                  onClick={() => swap(index, index - 1)}
                  aria-label={`Move ${column.name || `column ${index + 1}`} left`}
                  className={buttonClass("secondary")}
                >
                  <ArrowLeft aria-hidden size={16} />
                </button>
                <button
                  type="button"
                  disabled={index === columns.length - 1}
                  onClick={() => swap(index, index + 1)}
                  aria-label={`Move ${column.name || `column ${index + 1}`} right`}
                  className={buttonClass("secondary")}
                >
                  <ArrowRight aria-hidden size={16} />
                </button>
                <button
                  type="button"
                  onClick={() => remove(index)}
                  aria-label={`Remove ${column.name || `column ${index + 1}`}`}
                  className={buttonClass("secondary")}
                >
                  <Trash2 aria-hidden size={16} />
                </button>
              </div>
            </li>
          ))}
        </ol>
        <button
          type="button"
          onClick={add}
          disabled={columns.length >= MAX_COLUMNS}
          className={`mt-2 ${buttonClass("secondary")}`}
        >
          <Plus aria-hidden size={16} />
          Add column
        </button>
      </section>

      <section aria-labelledby="board-statuses">
        <h3 id="board-statuses" className="mb-1 font-semibold">
          Statuses
        </h3>
        <p className="mb-3 text-sm text-muted">
          Dragging a card into a column moves it into one of that column&apos;s statuses. Items in a
          status that isn&apos;t on the board stay in the Items list.
        </p>
        <ul className="divide-y divide-line rounded-md border border-line">
          {statuses.map((status) => (
            <li key={status.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
              <StatusLozenge name={status.name} category={status.category} showCategory />
              <label className="text-sm">
                <span className="sr-only">Column for {status.name}</span>
                <select
                  value={placed[status.id]}
                  onChange={(event) => setPlaced({ ...placed, [status.id]: event.target.value })}
                  className={`py-1 text-sm ${inputClass}`}
                >
                  {columns.map((column, index) => (
                    <option key={column.id} value={column.id}>
                      {column.name.trim() || `Column ${index + 1}`}
                    </option>
                  ))}
                  <option value={OFF}>Not on the board</option>
                </select>
              </label>
            </li>
          ))}
        </ul>
        {off.length > 0 && (
          <p className="mt-2 text-sm text-muted">
            Not on the board: {off.map((s) => s.name).join(", ")}.
          </p>
        )}
      </section>

      {kanban && (
        <section aria-labelledby="board-done">
          <h3 id="board-done" className="mb-1 font-semibold">
            Done items
          </h3>
          <label htmlFor={daysId} className="mb-1 block text-sm">
            Hide items from the board this long after they reach a Done status
          </label>
          <select
            id={daysId}
            value={days_}
            onChange={(event) => setDays(event.target.value === "all" ? null : Number(event.target.value))}
            className={`py-1 text-sm ${inputClass}`}
          >
            {dayChoices.map((choice) => (
              <option key={choice} value={choice}>
                {choice === 1 ? "1 day" : `${choice} days`}
                {choice === DEFAULT_HIDE_DONE_DAYS ? " (default)" : ""}
              </option>
            ))}
            <option value="all">Never hide them</option>
          </select>
        </section>
      )}

      {kanban && (
        <section aria-labelledby="board-backlog">
          <h3 id="board-backlog" className="mb-1 font-semibold">
            Backlog
          </h3>
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              className="mt-1"
              checked={backlog}
              onChange={(event) => setBacklog(event.target.checked)}
            />
            <span>
              Use a backlog. The first column{columns[0]?.name.trim() ? `, ${columns[0].name.trim()},` : ""} leaves
              the board, and its items are ranked on a Backlog screen instead.
            </span>
          </label>
        </section>
      )}

      <div className="space-y-3">
        {problems.length > 0 && (
          <ul className="list-inside list-disc rounded-md border-l-4 border-warning bg-warning-soft px-4 py-2 text-sm">
            {[...new Set(problems.map((problem) => describeBoardProblem(problem, settings)))].map((text) => (
              <li key={text}>{text}</li>
            ))}
          </ul>
        )}
        <div aria-live="polite">
          {message && (
            <p
              role={message.kind === "error" ? "alert" : "status"}
              className={`rounded-md border-l-4 px-3 py-2 text-sm ${
                message.kind === "error" ? "border-danger bg-danger-soft" : "border-success bg-success-soft"
              }`}
            >
              {message.text}
            </p>
          )}
        </div>
        <button
          type="button"
          disabled={pending || problems.length > 0}
          onClick={() => void save()}
          className={buttonClass("primary")}
        >
          Save board
        </button>
        <p className="text-sm text-muted">Limits are whole numbers from 1 to {MAX_CARD_LIMIT}; leave one empty for none.</p>
      </div>
    </div>
  );
}
