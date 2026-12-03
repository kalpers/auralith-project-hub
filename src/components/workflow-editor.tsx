"use client";

import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";

import {
  discardWorkflowDraftAction,
  publishWorkflowAction,
  saveWorkflowDraftAction,
} from "@/app/projects/workflow-actions";
import {
  CATEGORY_LABELS,
  describeProblem,
  MAX_STATUS_NAME,
  MAX_TRANSITION_NAME,
  REQUIRABLE_FIELD_LABELS,
  REQUIRABLE_FIELDS,
  RULE_PERMISSIONS,
  STATUS_CATEGORIES,
  validateWorkflow,
  type RequirableField,
  type RulePermission,
  type StatusCategory,
  type WorkflowDefinition,
} from "@/modules/workflows/workflow-rules";

import { buttonClass, inputClass, Notice } from "./fields";
import { PERMISSION_LABELS } from "./project-labels";
import { WorkflowDiagram } from "./workflow-diagram";

type Transition = WorkflowDefinition["transitions"][number];
type Message = { kind: "success" | "error"; text: string } | null;

function nextNewId(definition: WorkflowDefinition): number {
  const used = definition.statuses
    .map((status) => /^new-(\d+)$/.exec(status.id)?.[1])
    .filter((value): value is string => value !== undefined)
    .map(Number);
  return used.length === 0 ? 1 : Math.max(...used) + 1;
}

function IconButton({
  label,
  onClick,
  disabled,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="inline-flex size-9 shrink-0 items-center justify-center rounded text-muted hover:bg-hover hover:text-fg disabled:opacity-40 disabled:hover:bg-transparent"
    >
      {children}
    </button>
  );
}

/**
 * The workflow editor for project administrators (3.3, Phase 6 C3, D13): a status list and a
 * transition list, with the diagram and any problems kept current as you edit. Work is saved as a
 * draft and published as the next version. Statuses removed while they hold items need a target.
 */
export function WorkflowEditor({
  projectId,
  version,
  published,
  draft,
  counts,
  busy,
}: {
  projectId: string;
  version: number;
  published: WorkflowDefinition;
  draft: WorkflowDefinition | null;
  /** Items per status, for the statuses that hold any. */
  counts: Record<string, number>;
  /** A status move is still running, so publishing waits. */
  busy: boolean;
}) {
  const router = useRouter();
  const [definition, setDefinition] = useState<WorkflowDefinition>(draft ?? published);
  const [moves, setMoves] = useState<Record<string, string>>({});
  const [dirty, setDirty] = useState(false);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<Message>(null);
  // After a save or publish the server sends a new version: start from it, keeping the message
  // that says what happened. Unsaved edits are kept if someone else changed the workflow meanwhile.
  const [shownVersion, setShownVersion] = useState(version);
  /** The version these edits started from, which saving and publishing are checked against. */
  const [baseVersion, setBaseVersion] = useState(version);
  if (shownVersion !== version) {
    setShownVersion(version);
    if (dirty) {
      setMessage({
        kind: "error",
        text: "Someone else changed this workflow. Your edits are kept here, but saving them will be refused: reload to start from the latest version.",
      });
    } else {
      setBaseVersion(version);
      setDefinition(draft ?? published);
      setMoves({});
    }
  }

  const change = (next: WorkflowDefinition) => {
    setDefinition(next);
    setDirty(true);
    setMessage(null);
  };
  const problems = useMemo(() => validateWorkflow(definition), [definition]);
  const names = new Map(definition.statuses.map((status) => [status.id, status.name.trim() || "Unnamed"]));
  const removedWithItems = published.statuses.filter(
    (status) => !names.has(status.id) && (counts[status.id] ?? 0) > 0,
  );
  const movesChosen = removedWithItems.every((status) => names.has(moves[status.id] ?? ""));

  const updateStatus = (id: string, patch: Partial<{ name: string; category: StatusCategory }>) =>
    change({
      ...definition,
      statuses: definition.statuses.map((status) => (status.id === id ? { ...status, ...patch } : status)),
    });
  const moveStatus = (index: number, by: -1 | 1) => {
    const statuses = [...definition.statuses];
    [statuses[index], statuses[index + by]] = [statuses[index + by], statuses[index]];
    change({ ...definition, statuses });
  };
  const removeStatus = (id: string) => {
    const statuses = definition.statuses.filter((status) => status.id !== id);
    change({
      initial: definition.initial === id ? (statuses[0]?.id ?? "") : definition.initial,
      statuses,
      transitions: definition.transitions.filter((t) => t.from !== id && t.to !== id),
    });
  };
  const addStatus = () => {
    const id = `new-${nextNewId(definition)}`;
    change({
      ...definition,
      statuses: [...definition.statuses, { id, name: "", category: "in_progress" }],
      // A new status can be reached from anywhere until the admin decides otherwise.
      transitions: [
        ...definition.transitions,
        { from: null, to: id, name: "", permission: null, requiredFields: [] },
      ],
    });
  };
  const updateTransition = (index: number, patch: Partial<Transition>) =>
    change({
      ...definition,
      transitions: definition.transitions.map((t, i) => (i === index ? { ...t, ...patch } : t)),
    });
  const addTransition = () =>
    change({
      ...definition,
      transitions: [
        ...definition.transitions,
        {
          from: definition.statuses[0]?.id ?? null,
          to: definition.statuses[1]?.id ?? definition.statuses[0]?.id ?? "",
          name: "",
          permission: null,
          requiredFields: [],
        },
      ],
    });

  const run = async (work: () => Promise<{ ok: boolean; message?: string }>, done: string) => {
    setPending(true);
    try {
      const result = await work();
      if (!result.ok) {
        setMessage({ kind: "error", text: result.message ?? "Something went wrong." });
        return;
      }
      setDirty(false);
      setMessage({ kind: "success", text: done });
      router.refresh();
    } finally {
      setPending(false);
    }
  };
  const save = () =>
    run(
      async () => {
        const result = await saveWorkflowDraftAction({ projectId, version: baseVersion, draft: definition });
        return result.ok ? { ok: true } : { ok: false, message: result.message };
      },
      "Draft saved. Nothing changes for items until you publish.",
    );
  const publish = () =>
    run(
      async () => {
        const result = await publishWorkflowAction({ projectId, version: baseVersion, definition, moves });
        if (!result.ok) return { ok: false, message: result.message };
        return { ok: true };
      },
      removedWithItems.length > 0
        ? "Published. Items in removed statuses are being moved."
        : "Published. Items use the new workflow now.",
    );
  const discard = () =>
    run(async () => {
      const result = await discardWorkflowDraftAction({ projectId, version: baseVersion });
      if (result.ok) setDefinition(published);
      return result.ok ? { ok: true } : { ok: false, message: result.message };
    }, "Draft discarded.");

  const statusOptions = definition.statuses.map((status) => (
    <option key={status.id} value={status.id}>
      {names.get(status.id)}
    </option>
  ));

  return (
    <div className="space-y-6">
      <section aria-labelledby="editor-diagram">
        <h3 id="editor-diagram" className="mb-2 font-semibold">
          {dirty || draft ? "Preview" : "Diagram"}
        </h3>
        <WorkflowDiagram definition={definition} />
      </section>

      <section aria-labelledby="editor-statuses">
        <h3 id="editor-statuses" className="mb-1 font-semibold">
          Statuses
        </h3>
        <p className="mb-2 text-sm text-muted">
          In board order. Boards and reports use each status&apos;s category. New items start in the
          status marked &quot;Start here&quot;.
        </p>
        <ol className="divide-y divide-line rounded-lg border border-line">
          {definition.statuses.map((status, index) => {
            const label = names.get(status.id);
            const items = counts[status.id] ?? 0;
            return (
              <li key={status.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
                <input
                  aria-label={`Name of status ${index + 1}`}
                  value={status.name}
                  maxLength={MAX_STATUS_NAME}
                  placeholder="Status name"
                  autoComplete="off"
                  onChange={(event) => updateStatus(status.id, { name: event.target.value })}
                  className={`w-44 min-w-0 flex-1 py-1 text-sm ${inputClass}`}
                />
                <select
                  aria-label={`Category of ${label}`}
                  value={status.category}
                  onChange={(event) =>
                    updateStatus(status.id, { category: event.target.value as StatusCategory })
                  }
                  className={`w-auto py-1 text-sm ${inputClass}`}
                >
                  {STATUS_CATEGORIES.map((category) => (
                    <option key={category} value={category}>
                      {CATEGORY_LABELS[category]}
                    </option>
                  ))}
                </select>
                <label className="inline-flex items-center gap-1 text-sm">
                  <input
                    type="radio"
                    name="initial"
                    checked={definition.initial === status.id}
                    onChange={() => change({ ...definition, initial: status.id })}
                  />
                  Start here
                </label>
                {items > 0 && (
                  <span className="text-xs text-muted">{items === 1 ? "1 item" : `${items} items`}</span>
                )}
                <span className="ml-auto flex">
                  <IconButton label={`Move ${label} earlier`} disabled={index === 0} onClick={() => moveStatus(index, -1)}>
                    <ArrowUp aria-hidden size={16} />
                  </IconButton>
                  <IconButton
                    label={`Move ${label} later`}
                    disabled={index === definition.statuses.length - 1}
                    onClick={() => moveStatus(index, 1)}
                  >
                    <ArrowDown aria-hidden size={16} />
                  </IconButton>
                  <IconButton label={`Remove ${label}`} onClick={() => removeStatus(status.id)}>
                    <Trash2 aria-hidden size={16} />
                  </IconButton>
                </span>
              </li>
            );
          })}
        </ol>
        <button type="button" onClick={addStatus} className={`mt-2 ${buttonClass("secondary")}`}>
          <Plus aria-hidden size={16} />
          Add status
        </button>
      </section>

      <section aria-labelledby="editor-transitions">
        <h3 id="editor-transitions" className="mb-1 font-semibold">
          Transitions
        </h3>
        <p className="mb-2 text-sm text-muted">
          The moves items can make. &quot;Any status&quot; lets an item move here from wherever it is.
          Everyone who makes a move needs &quot;{PERMISSION_LABELS["items.transition"]}&quot;; a
          transition can also ask for another permission, and for fields to be filled first.
        </p>
        <ul className="space-y-2">
          {definition.transitions.map((transition, index) => (
            <li key={index} className="rounded-lg border border-line p-3">
              <fieldset>
                <legend className="text-sm font-semibold">Transition {index + 1}</legend>
                <div className="mt-2 grid gap-2 sm:grid-cols-2">
                  <label className="text-sm">
                    From
                    <select
                      value={transition.from ?? ""}
                      onChange={(event) => updateTransition(index, { from: event.target.value || null })}
                      className={`mt-1 py-1 text-sm ${inputClass}`}
                    >
                      <option value="">Any status</option>
                      {statusOptions}
                    </select>
                  </label>
                  <label className="text-sm">
                    To
                    <select
                      value={transition.to}
                      onChange={(event) => updateTransition(index, { to: event.target.value })}
                      className={`mt-1 py-1 text-sm ${inputClass}`}
                    >
                      {statusOptions}
                    </select>
                  </label>
                  <label className="text-sm">
                    Name (optional)
                    <input
                      value={transition.name}
                      maxLength={MAX_TRANSITION_NAME}
                      autoComplete="off"
                      placeholder={`Move to ${names.get(transition.to) ?? "…"}`}
                      onChange={(event) => updateTransition(index, { name: event.target.value })}
                      className={`mt-1 py-1 text-sm ${inputClass}`}
                    />
                  </label>
                  <label className="text-sm">
                    Also needs permission
                    <select
                      value={transition.permission ?? ""}
                      onChange={(event) =>
                        updateTransition(index, {
                          permission: (event.target.value || null) as RulePermission | null,
                        })
                      }
                      className={`mt-1 py-1 text-sm ${inputClass}`}
                    >
                      <option value="">No other permission</option>
                      {RULE_PERMISSIONS.map((permission) => (
                        <option key={permission} value={permission}>
                          {permission === "project.administer"
                            ? "Administer the project (administrators only)"
                            : PERMISSION_LABELS[permission]}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <fieldset className="mt-2">
                  <legend className="text-sm">Fields that must be filled first</legend>
                  <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
                    {REQUIRABLE_FIELDS.map((field: RequirableField) => (
                      <label key={field} className="inline-flex items-center gap-1.5 text-sm">
                        <input
                          type="checkbox"
                          checked={transition.requiredFields.includes(field)}
                          onChange={(event) =>
                            updateTransition(index, {
                              requiredFields: event.target.checked
                                ? [...transition.requiredFields, field]
                                : transition.requiredFields.filter((f) => f !== field),
                            })
                          }
                        />
                        {REQUIRABLE_FIELD_LABELS[field]}
                      </label>
                    ))}
                  </div>
                </fieldset>
                <button
                  type="button"
                  onClick={() =>
                    change({
                      ...definition,
                      transitions: definition.transitions.filter((_, i) => i !== index),
                    })
                  }
                  className={`mt-2 ${buttonClass("quiet")}`}
                >
                  <Trash2 aria-hidden size={16} />
                  Remove transition {index + 1}
                </button>
              </fieldset>
            </li>
          ))}
        </ul>
        <button type="button" onClick={addTransition} className={`mt-2 ${buttonClass("secondary")}`}>
          <Plus aria-hidden size={16} />
          Add transition
        </button>
      </section>

      {removedWithItems.length > 0 && (
        <section aria-labelledby="editor-moves">
          <h3 id="editor-moves" className="mb-1 font-semibold">
            Items in removed statuses
          </h3>
          <p className="mb-2 text-sm text-muted">
            Choose where their items go. They are moved when you publish, and their history says the
            workflow moved them.
          </p>
          <ul className="space-y-2">
            {removedWithItems.map((status) => (
              <li key={status.id}>
                <label className="text-sm">
                  {status.name} ({counts[status.id] === 1 ? "1 item" : `${counts[status.id]} items`}) moves to
                  <select
                    value={moves[status.id] ?? ""}
                    onChange={(event) => setMoves({ ...moves, [status.id]: event.target.value })}
                    className={`mt-1 py-1 text-sm ${inputClass}`}
                  >
                    <option value="">Choose a status</option>
                    {statusOptions}
                  </select>
                </label>
              </li>
            ))}
          </ul>
        </section>
      )}

      <div aria-live="polite">
        {problems.length > 0 && (
          <Notice kind="warning">
            <p className="font-semibold">Before publishing:</p>
            <ul className="list-inside list-disc">
              {problems.map((problem, index) => (
                <li key={index}>{describeProblem(problem, definition)}</li>
              ))}
            </ul>
          </Notice>
        )}
        {busy && (
          <Notice kind="info">Items are still being moved after the last change. Publish again when that has finished.</Notice>
        )}
        {message && <Notice kind={message.kind === "success" ? "success" : "danger"}>{message.text}</Notice>}
      </div>

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={pending || problems.length > 0 || !movesChosen || busy}
          onClick={() => void publish()}
          className={buttonClass("primary")}
        >
          Publish
        </button>
        <button
          type="button"
          disabled={pending || !dirty}
          onClick={() => void save()}
          className={buttonClass("secondary")}
        >
          Save draft
        </button>
        {(draft || dirty) && (
          <button
            type="button"
            disabled={pending}
            onClick={() => (draft ? void discard() : (setDefinition(published), setDirty(false)))}
            className={buttonClass("quiet")}
          >
            {draft ? "Discard draft" : "Undo changes"}
          </button>
        )}
      </div>
    </div>
  );
}
