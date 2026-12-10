"use client";

import { Clock, Pencil } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";

import {
  correctWorkLogAction,
  logWorkAction,
  setOriginalEstimateAction,
  setRemainingTimeAction,
} from "@/app/items/time-actions";
import {
  describeTime,
  formatDuration,
  MAX_WORK_NOTE,
  parseDuration,
  type RemainingChoice,
  type TimeSummary,
} from "@/modules/time-tracking/time-rules";
import type { ShownWorkLog } from "@/modules/time-tracking/work-logs";

import { DateText, formatTime } from "./dates";
import { buttonClass, Empty, inputClass } from "./fields";
import { FieldMessage, type Message } from "./item-fields";
import { newRequestKey } from "@/components/request-key";

export type ItemTime = TimeSummary & {
  storedRemaining: number | null;
  ownOriginal: number | null;
  unit: "points" | "hours";
  mayLog: boolean;
  mayEditOriginal: boolean;
};

const DURATION_HINT = "Like 2h, 45m or 1h 30m.";

/** Today in the person's own time zone, as `YYYY-MM-DD` (D14). */
function localToday(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** Spent against remaining, beside the words that carry the meaning (D19). */
function TimeBar({ time }: { time: ItemTime }) {
  const remaining = time.remaining ?? 0;
  const whole = Math.max(time.spent + remaining, time.original ?? 0, 1);
  const spentShare = Math.min(100, (time.spent / whole) * 100);
  const over = time.over > 0;
  return (
    <div aria-hidden className="mt-1 h-2 w-full overflow-hidden rounded-full bg-hover">
      <div className={`h-full ${over ? "bg-warning" : "bg-accent"}`} style={{ width: `${spentShare}%` }} />
    </div>
  );
}

/** A duration typed in a box, checked as it is typed. */
function DurationInput({
  id,
  value,
  onChange,
  invalid,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  invalid: boolean;
}) {
  return (
    <input
      id={id}
      autoComplete="off"
      value={value}
      maxLength={20}
      aria-invalid={invalid}
      aria-describedby={`${id}-hint`}
      onChange={(event) => onChange(event.target.value)}
      className={`w-32 py-1 text-sm ${inputClass}`}
    />
  );
}

/** Logging time (9.5, D14, D17): the time, the day, a note, and what happens to the remaining time. */
function LogWorkForm({ itemId, onDone }: { itemId: string; onDone: () => void }) {
  const router = useRouter();
  const ids = { time: useId(), date: useId(), note: useId(), remaining: useId(), set: useId() };
  const [time, setTime] = useState("");
  const [date, setDate] = useState(localToday);
  const [note, setNote] = useState("");
  const [choice, setChoice] = useState<RemainingChoice["kind"]>("reduce");
  const [setTo, setSetTo] = useState("");
  const [requestKey] = useState(() => newRequestKey());
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<Message>(null);
  const minutes = parseDuration(time);
  const setMinutes = parseDuration(setTo, { allowZero: true });

  const submit = async () => {
    if (minutes === null) {
      setMessage({ kind: "error", text: `Enter the time spent. ${DURATION_HINT}` });
      return;
    }
    if (choice === "set" && setMinutes === null) {
      setMessage({ kind: "error", text: `Enter the remaining time. ${DURATION_HINT}` });
      return;
    }
    const remaining: RemainingChoice = choice === "set" ? { kind: "set", minutes: setMinutes! } : { kind: choice };
    setPending(true);
    try {
      const result = await logWorkAction({ itemId, workDate: date, minutes, note, remaining, requestKey });
      if (!result.ok) {
        setMessage({ kind: "error", text: result.message });
        return;
      }
      router.refresh();
      onDone();
    } finally {
      setPending(false);
    }
  };

  return (
    <form
      aria-label="Log work"
      className="mt-2 space-y-3 rounded-md border border-line p-3"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className="flex flex-wrap gap-3">
        <div>
          <label htmlFor={ids.time} className="block text-sm font-medium">
            Time spent
          </label>
          <DurationInput id={ids.time} value={time} onChange={setTime} invalid={time !== "" && minutes === null} />
          <p id={`${ids.time}-hint`} className="mt-1 text-xs text-muted">
            {DURATION_HINT}
          </p>
        </div>
        <div>
          <label htmlFor={ids.date} className="block text-sm font-medium">
            Day
          </label>
          <input
            id={ids.date}
            type="date"
            min="2000-01-01"
            max={localToday()}
            value={date}
            required
            onChange={(event) => setDate(event.target.value)}
            className={`py-1 text-sm ${inputClass}`}
          />
        </div>
      </div>
      <div>
        <label htmlFor={ids.note} className="block text-sm font-medium">
          Note <span className="font-normal text-muted">(optional)</span>
        </label>
        <textarea
          id={ids.note}
          rows={2}
          maxLength={MAX_WORK_NOTE}
          value={note}
          onChange={(event) => setNote(event.target.value)}
          className={`w-full text-sm ${inputClass}`}
        />
      </div>
      <fieldset>
        <legend className="text-sm font-medium">Remaining time</legend>
        {(
          [
            ["reduce", "Reduce it by the time logged"],
            ["set", "Set it to"],
            ["leave", "Leave it"],
          ] as const
        ).map(([value, text]) => (
          <label key={value} className="mt-1 flex items-center gap-2 text-sm">
            <input
              type="radio"
              name={ids.remaining}
              value={value}
              checked={choice === value}
              onChange={() => setChoice(value)}
            />
            {text}
          </label>
        ))}
        {choice === "set" && (
          <div className="mt-1 ml-6">
            <label htmlFor={ids.set} className="sr-only">
              Remaining time
            </label>
            <DurationInput id={ids.set} value={setTo} onChange={setSetTo} invalid={setTo !== "" && setMinutes === null} />
            <p id={`${ids.set}-hint`} className="mt-1 text-xs text-muted">
              {DURATION_HINT} 0m for none.
            </p>
          </div>
        )}
      </fieldset>
      <div className="flex gap-2">
        <button type="submit" disabled={pending} className={buttonClass("primary")}>
          Log work
        </button>
        <button type="button" disabled={pending} onClick={onDone} className={buttonClass("secondary")}>
          Cancel
        </button>
      </div>
      <FieldMessage message={message} />
    </form>
  );
}

const CHANGED_ELSEWHERE = "Someone else changed this time, so yours wasn't saved. Their value is shown now.";

/** A duration edited in place: the remaining time, or a points project's original estimate (D17, D18). */
function DurationField({
  label,
  value,
  shown,
  empty,
  onSave,
}: {
  label: string;
  /** The stored value, which the save is checked against. */
  value: number | null;
  /** What the screen shows, which may be worked out from other values. */
  shown: string;
  empty: string;
  onSave: (shown: number | null, minutes: number | null) => Promise<{ ok: true; value: { outcome: string } } | { ok: false; message: string }>;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState("");
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<Message>(null);
  const inputId = useId();
  const minutes = parseDuration(text, { allowZero: true });

  const save = async (next: number | null) => {
    setPending(true);
    try {
      const result = await onSave(value, next);
      if (!result.ok) {
        setMessage({ kind: "error", text: result.message });
        return;
      }
      router.refresh();
      setEditing(false);
      setMessage(result.value.outcome === "conflict" ? { kind: "conflict", text: CHANGED_ELSEWHERE } : null);
    } finally {
      setPending(false);
    }
  };

  return (
    <div className="grid grid-cols-[7rem_1fr] items-start gap-x-3 py-1">
      <dt className="pt-1.5 text-sm font-medium text-muted">{label}</dt>
      <dd className="min-w-0 text-sm">
        {editing ? (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (minutes === null) setMessage({ kind: "error", text: `Use a time. ${DURATION_HINT}` });
              else void save(minutes);
            }}
          >
            <label htmlFor={inputId} className="sr-only">
              {label}
            </label>
            <DurationInput id={inputId} value={text} onChange={setText} invalid={text !== "" && minutes === null} />
            <p id={`${inputId}-hint`} className="mt-1 text-xs text-muted">
              {DURATION_HINT}
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              <button type="submit" disabled={pending} className={buttonClass("primary")}>
                Save
              </button>
              <button type="button" disabled={pending} onClick={() => setEditing(false)} className={buttonClass("secondary")}>
                Cancel
              </button>
              {value !== null && (
                <button type="button" disabled={pending} onClick={() => void save(null)} className={buttonClass("quiet")}>
                  {empty}
                </button>
              )}
            </div>
          </form>
        ) : (
          <div className="flex items-center gap-1">
            <span className="pt-0.5">{shown}</span>
            <button
              type="button"
              aria-label={`Edit ${label.toLowerCase()}`}
              title={`Edit ${label.toLowerCase()}`}
              onClick={() => {
                setText(value === null ? "" : formatDuration(value));
                setMessage(null);
                setEditing(true);
              }}
              className="inline-flex size-8 shrink-0 items-center justify-center rounded text-muted hover:bg-hover hover:text-fg"
            >
              <Pencil aria-hidden size={16} />
            </button>
          </div>
        )}
        <FieldMessage message={message} />
      </dd>
    </div>
  );
}

/**
 * The time tracking block in the details panel (9.5, D19): spent against remaining in a bar and in
 * words, the original estimate, and Log work for people who may.
 */
export function TimeTracking({ itemId, time }: { itemId: string; time: ItemTime }) {
  const [logging, setLogging] = useState(false);
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="mt-6 rounded-lg border border-line px-3 py-2">
      <h2 id={headingId} className="flex items-center gap-1.5 font-semibold">
        <Clock aria-hidden size={16} />
        Time tracking
      </h2>
      <TimeBar time={time} />
      <p className="mt-1 text-sm">{describeTime(time)}.</p>
      <dl className="mt-1">
        {time.mayEditOriginal ? (
          <DurationField
            label="Original estimate"
            value={time.ownOriginal}
            shown={time.original === null ? "None" : formatDuration(time.original)}
            empty="Clear estimate"
            onSave={(shown, minutes) => setOriginalEstimateAction({ itemId, shown, minutes })}
          />
        ) : (
          <div className="grid grid-cols-[7rem_1fr] gap-x-3 py-1">
            <dt className="text-sm font-medium text-muted">Original estimate</dt>
            <dd className="text-sm">
              {time.original === null ? "None" : formatDuration(time.original)}
              {time.unit === "hours" && <span className="block text-xs text-muted">The item&apos;s estimate.</span>}
            </dd>
          </div>
        )}
        <div className="grid grid-cols-[7rem_1fr] gap-x-3 py-1">
          <dt className="text-sm font-medium text-muted">Logged</dt>
          <dd className="text-sm">{formatDuration(time.spent)}</dd>
        </div>
        {time.mayLog ? (
          <DurationField
            label="Remaining"
            value={time.storedRemaining}
            shown={
              time.remaining === null
                ? "Not set"
                : `${formatDuration(time.remaining)}${time.storedRemaining === null ? " (estimate less time logged)" : ""}`
            }
            empty="Work it out from the estimate"
            onSave={(shown, minutes) => setRemainingTimeAction({ itemId, shown, minutes })}
          />
        ) : (
          <div className="grid grid-cols-[7rem_1fr] gap-x-3 py-1">
            <dt className="text-sm font-medium text-muted">Remaining</dt>
            <dd className="text-sm">{time.remaining === null ? "Not set" : formatDuration(time.remaining)}</dd>
          </div>
        )}
      </dl>
      {time.mayLog &&
        (logging ? (
          <LogWorkForm itemId={itemId} onDone={() => setLogging(false)} />
        ) : (
          <button type="button" onClick={() => setLogging(true)} className={buttonClass("secondary", "mt-2")}>
            Log work
          </button>
        ))}
    </section>
  );
}

/** Corrects or removes a log (C4, D15): a new entry replaces it; the original stays in the list. */
function CorrectLogForm({ log, onDone }: { log: ShownWorkLog; onDone: () => void }) {
  const router = useRouter();
  const ids = { time: useId(), date: useId(), note: useId() };
  const [time, setTime] = useState(log.minutes === null ? "" : formatDuration(log.minutes));
  const [date, setDate] = useState(log.workDate ?? localToday());
  const [note, setNote] = useState(log.note);
  const [remove, setRemove] = useState(false);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<Message>(null);
  const minutes = parseDuration(time);

  const submit = async () => {
    if (!remove && minutes === null) {
      setMessage({ kind: "error", text: `Enter the time spent. ${DURATION_HINT}` });
      return;
    }
    setPending(true);
    try {
      const result = await correctWorkLogAction({
        logId: log.id,
        replacement: remove ? null : { workDate: date, minutes: minutes!, note },
      });
      if (!result.ok) {
        setMessage({ kind: "error", text: result.message });
        return;
      }
      router.refresh();
      onDone();
    } finally {
      setPending(false);
    }
  };

  return (
    <form
      aria-label="Correct this work log"
      className="mt-2 space-y-3 rounded-md border border-line p-3"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={remove} onChange={(event) => setRemove(event.target.checked)} />
        Remove this entry
      </label>
      {!remove && (
        <>
          <div className="flex flex-wrap gap-3">
            <div>
              <label htmlFor={ids.time} className="block text-sm font-medium">
                Time spent
              </label>
              <DurationInput id={ids.time} value={time} onChange={setTime} invalid={time !== "" && minutes === null} />
              <p id={`${ids.time}-hint`} className="mt-1 text-xs text-muted">
                {DURATION_HINT}
              </p>
            </div>
            <div>
              <label htmlFor={ids.date} className="block text-sm font-medium">
                Day
              </label>
              <input
                id={ids.date}
                type="date"
                min="2000-01-01"
                max={localToday()}
                value={date}
                required
                onChange={(event) => setDate(event.target.value)}
                className={`py-1 text-sm ${inputClass}`}
              />
            </div>
          </div>
          <div>
            <label htmlFor={ids.note} className="block text-sm font-medium">
              Note <span className="font-normal text-muted">(optional)</span>
            </label>
            <textarea
              id={ids.note}
              rows={2}
              maxLength={MAX_WORK_NOTE}
              value={note}
              onChange={(event) => setNote(event.target.value)}
              className={`w-full text-sm ${inputClass}`}
            />
          </div>
        </>
      )}
      <p className="text-xs text-muted">The original entry stays in the list, marked as corrected. The remaining time doesn&apos;t change.</p>
      <div className="flex gap-2">
        <button type="submit" disabled={pending} className={buttonClass(remove ? "danger" : "primary")}>
          {remove ? "Remove entry" : "Save correction"}
        </button>
        <button type="button" disabled={pending} onClick={onDone} className={buttonClass("secondary")}>
          Cancel
        </button>
      </div>
      <FieldMessage message={message} />
    </form>
  );
}

/** What one log row says, in words. */
export function describeLog(log: ShownWorkLog): string {
  if (log.kind === "removal") return `${log.writtenBy?.name ?? log.person.name} removed a work log`;
  const amount = `${formatDuration(log.minutes!)} on`;
  const who = log.kind === "correction" ? `${log.writtenBy?.name ?? log.person.name} corrected a work log: ` : "";
  const whose = log.kind === "correction" && log.writtenBy ? `${log.person.name}, ` : "";
  return `${who}${whose}${amount}`;
}

/** One work log, with its correction state and Correct (D10, D15). */
export function WorkLogRow({ log }: { log: ShownWorkLog }) {
  const [correcting, setCorrecting] = useState(false);
  const replaced = log.replacedBy !== null;
  return (
    <article aria-label={`Work log by ${log.person.name}`} className="py-2 text-sm">
      <p className={replaced ? "text-muted line-through" : undefined}>
        {log.kind === "log" && <span className="font-medium">{log.person.name} </span>}
        {log.kind === "log" ? "logged " : ""}
        {log.kind === "log" ? (
          <>
            {formatDuration(log.minutes!)} on <DateText value={log.workDate} />
          </>
        ) : log.kind === "correction" ? (
          <>
            {describeLog(log)} <DateText value={log.workDate} />
          </>
        ) : (
          describeLog(log)
        )}
      </p>
      {log.note && <p className={`mt-0.5 whitespace-pre-line break-words ${replaced ? "text-muted" : ""}`}>{log.note}</p>}
      <p className="text-xs text-muted">
        <DateText value={log.createdAt} time />
        {log.replacedBy && (
          <span title={formatTime(new Date(log.replacedBy.at))}>
            {" "}
            · {log.replacedBy.kind === "removal" ? "Removed" : "Corrected"} by {log.replacedBy.name}
          </span>
        )}
      </p>
      {log.mayCorrect &&
        (correcting ? (
          <CorrectLogForm log={log} onDone={() => setCorrecting(false)} />
        ) : (
          <button
            type="button"
            aria-label={`Correct the work log of ${log.minutes === null ? "" : formatDuration(log.minutes)} by ${log.person.name}`}
            onClick={() => setCorrecting(true)}
            className={buttonClass("quiet", "mt-1 min-h-8 px-2")}
          >
            Correct
          </button>
        ))}
    </article>
  );
}

/** The Work log tab (D10): every log, newest first, corrected ones marked. */
export function WorkLogList({ logs }: { logs: ShownWorkLog[] }) {
  if (logs.length === 0) return <Empty>No work logged yet.</Empty>;
  return (
    <ul aria-label="Work log" className="divide-y divide-line rounded-md border border-line px-3">
      {logs.map((log) => (
        <li key={log.id}>
          <WorkLogRow log={log} />
        </li>
      ))}
    </ul>
  );
}
