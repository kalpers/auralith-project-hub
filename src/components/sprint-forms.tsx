"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState } from "react";

import { completeSprintAction, type SprintResult } from "@/app/projects/sprint-actions";
import type { CallResult } from "@/http/run-action";
import {
  addDays,
  DEFAULT_SPRINT_DAYS,
  MAX_SPRINT_GOAL,
  MAX_SPRINT_NAME,
  sprintTimeLeft,
} from "@/modules/sprints/sprint-rules";

import { formatDay } from "./dates";
import { buttonClass, inputClass } from "./fields";
import { newRequestKey } from "@/components/request-key";

export type SprintDetails = { name: string; goal: string; startDate: string | null; endDate: string | null };

/** Today as a calendar day in the browser's own time zone. */
export function today(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

/** The words for a sprint command's answer, or null when it worked. */
export function sprintMessage(result: CallResult<SprintResult>): string | null {
  if (!result.ok) return result.message;
  return result.value.outcome === "refused" ? result.value.message : null;
}

function Problem({ text }: { text: string | null }) {
  return (
    <div aria-live="polite">
      {text && (
        <p role="alert" className="mt-2 rounded-md border-l-4 border-danger bg-danger-soft px-3 py-2 text-sm">
          {text}
        </p>
      )}
    </div>
  );
}

/**
 * A sprint's name, goal and dates, for editing or starting it (Phase 8 D3, D5, D7). Starting needs
 * both dates, filled in from today for two weeks when it has none.
 */
export function SprintDetailsPanel({
  heading,
  initial,
  starting,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  heading: string;
  initial: SprintDetails;
  starting: boolean;
  submitLabel: string;
  /** Saves, and gives back what went wrong, or null. */
  onSubmit: (details: SprintDetails) => Promise<string | null>;
  onCancel: () => void;
}) {
  const id = useId();
  const start = initial.startDate ?? (starting ? today() : "");
  const [draft, setDraft] = useState({
    name: initial.name,
    goal: initial.goal,
    startDate: start,
    endDate: initial.endDate ?? (starting ? addDays(start, DEFAULT_SPRINT_DAYS) : ""),
  });
  const [problem, setProblem] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  useEffect(() => {
    document.getElementById(`${id}-name`)?.focus();
  }, [id]);

  const submit = async () => {
    setPending(true);
    try {
      setProblem(
        await onSubmit({
          name: draft.name,
          goal: draft.goal,
          startDate: draft.startDate || null,
          endDate: draft.endDate || null,
        }),
      );
    } finally {
      setPending(false);
    }
  };

  return (
    <div role="group" aria-labelledby={`${id}-heading`} className="my-3 rounded-md border border-line bg-raised p-3">
      <h3 id={`${id}-heading`} className="mb-2 text-sm font-semibold">
        {heading}
      </h3>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
        className="grid gap-3 sm:grid-cols-2"
      >
        <label className="text-sm font-medium sm:col-span-2">
          Sprint name
          <input
            id={`${id}-name`}
            required
            maxLength={MAX_SPRINT_NAME}
            value={draft.name}
            onChange={(event) => setDraft({ ...draft, name: event.target.value })}
            className={`mt-1 font-normal ${inputClass}`}
          />
        </label>
        <label className="text-sm font-medium sm:col-span-2">
          Goal <span className="font-normal text-muted">(optional)</span>
          <textarea
            rows={2}
            maxLength={MAX_SPRINT_GOAL}
            value={draft.goal}
            onChange={(event) => setDraft({ ...draft, goal: event.target.value })}
            className={`mt-1 font-normal ${inputClass}`}
          />
        </label>
        <label className="text-sm font-medium">
          Start date{!starting && <span className="font-normal text-muted"> (optional)</span>}
          <input
            type="date"
            required={starting}
            value={draft.startDate}
            onChange={(event) => setDraft({ ...draft, startDate: event.target.value })}
            className={`mt-1 font-normal ${inputClass}`}
          />
        </label>
        <label className="text-sm font-medium">
          End date{!starting && <span className="font-normal text-muted"> (optional)</span>}
          <input
            type="date"
            required={starting}
            value={draft.endDate}
            onChange={(event) => setDraft({ ...draft, endDate: event.target.value })}
            className={`mt-1 font-normal ${inputClass}`}
          />
        </label>
        <div className="flex flex-wrap gap-2 sm:col-span-2">
          <button type="submit" disabled={pending} className={buttonClass("primary")}>
            {submitLabel}
          </button>
          <button type="button" disabled={pending} onClick={onCancel} className={buttonClass("secondary")}>
            Cancel
          </button>
        </div>
      </form>
      <Problem text={problem} />
    </div>
  );
}

export type ActiveSprint = {
  id: string;
  name: string;
  version: number;
  done: number;
  unfinished: number;
  planned: { id: string; name: string }[];
};

/**
 * Completing the active sprint (5.4, Phase 8 D6): where unfinished items go. The counts are of items
 * the person can view; others go the same way without being mentioned (C2).
 */
export function CompleteSprintPanel({ sprint, onCancel }: { sprint: ActiveSprint; onCancel: () => void }) {
  const router = useRouter();
  const id = useId();
  const [choice, setChoice] = useState<string>(sprint.planned[0] ? `sprint:${sprint.planned[0].id}` : "backlog");
  const [name, setName] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [requestKey] = useState(() => newRequestKey());
  useEffect(() => {
    document.getElementById(`${id}-heading`)?.focus();
  }, [id]);

  const submit = async () => {
    setPending(true);
    try {
      const destination =
        choice === "backlog"
          ? { kind: "backlog" }
          : choice === "new"
            ? { kind: "new", name: name.trim() || null }
            : { kind: "sprint", sprintId: choice.slice("sprint:".length) };
      const message = sprintMessage(
        await completeSprintAction({ sprintId: sprint.id, version: sprint.version, destination, requestKey }),
      );
      setProblem(message);
      if (!message) {
        onCancel();
        router.refresh();
      }
    } finally {
      setPending(false);
    }
  };

  const items = (count: number) => (count === 1 ? "1 item" : `${count} items`);
  return (
    <div role="group" aria-labelledby={`${id}-heading`} className="my-3 rounded-md border border-line bg-raised p-3">
      <h3 id={`${id}-heading`} tabIndex={-1} className="mb-1 text-sm font-semibold outline-none">
        Complete {sprint.name}
      </h3>
      <p className="mb-3 text-sm">
        {items(sprint.done)} done, {items(sprint.unfinished)} not done.
        {sprint.unfinished > 0 && " Items that aren't done move to:"}
      </p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        {sprint.unfinished > 0 && (
          <fieldset className="mb-3 space-y-2 text-sm">
            <legend className="sr-only">Where items that aren&apos;t done go</legend>
            {sprint.planned.map((planned) => (
              <label key={planned.id} className="flex items-center gap-2">
                <input
                  type="radio"
                  name={`${id}-to`}
                  checked={choice === `sprint:${planned.id}`}
                  onChange={() => setChoice(`sprint:${planned.id}`)}
                />
                {planned.name}
              </label>
            ))}
            <label className="flex items-center gap-2">
              <input type="radio" name={`${id}-to`} checked={choice === "new"} onChange={() => setChoice("new")} />
              A new sprint
            </label>
            {choice === "new" && (
              <label className="ml-6 block max-w-sm font-medium">
                New sprint name <span className="font-normal text-muted">(optional)</span>
                <input
                  maxLength={MAX_SPRINT_NAME}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  className={`mt-1 font-normal ${inputClass}`}
                />
              </label>
            )}
            <label className="flex items-center gap-2">
              <input
                type="radio"
                name={`${id}-to`}
                checked={choice === "backlog"}
                onChange={() => setChoice("backlog")}
              />
              The backlog
            </label>
          </fieldset>
        )}
        <div className="flex flex-wrap gap-2">
          <button type="submit" disabled={pending} className={buttonClass("primary")}>
            Complete sprint
          </button>
          <button type="button" disabled={pending} onClick={onCancel} className={buttonClass("secondary")}>
            Cancel
          </button>
        </div>
      </form>
      <Problem text={problem} />
    </div>
  );
}

/**
 * The Scrum board's header (Phase 8 D16): the active sprint's name, goal and dates, and "Complete
 * sprint" for people who manage sprints. Without one, a pointer to the backlog.
 */
export function SprintBanner({
  sprint,
  mayManage,
  backlogHref,
}: {
  sprint: (ActiveSprint & { goal: string; startDate: string | null; endDate: string | null }) | null;
  mayManage: boolean;
  backlogHref: string;
}) {
  const [completing, setCompleting] = useState(false);
  if (!sprint) {
    return (
      <p className="mb-4 rounded-md border border-line bg-sidebar px-3 py-2 text-sm">
        No sprint is running, so the board is empty.{" "}
        <Link href={backlogHref} className="text-link">
          Plan and start a sprint in the backlog
        </Link>
        .
      </p>
    );
  }
  const left = sprintTimeLeft(sprint.endDate, today());
  return (
    <section aria-label="Active sprint" className="mb-4 rounded-md border border-line bg-sidebar px-3 py-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h2 className="text-base font-semibold break-words">{sprint.name}</h2>
          <p className="text-sm text-muted">
            {sprint.startDate && sprint.endDate && (
              <>
                {formatDay(sprint.startDate)} to {formatDay(sprint.endDate)}
                {left && ` · ${left}`}
              </>
            )}
          </p>
        </div>
        {mayManage && !completing && (
          <button type="button" onClick={() => setCompleting(true)} className={buttonClass("secondary")}>
            Complete sprint
          </button>
        )}
      </div>
      {sprint.goal && <p className="mt-1 text-sm whitespace-pre-line break-words">Goal: {sprint.goal}</p>}
      {completing && <CompleteSprintPanel sprint={sprint} onCancel={() => setCompleting(false)} />}
    </section>
  );
}
