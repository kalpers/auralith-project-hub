import { z } from "zod";

import {
  PROJECT_PERMISSIONS,
  type ProjectPermission,
  type ProjectTemplate,
} from "@/modules/permissions/project-permissions";

/**
 * Rules for workflows that need no database (Phase 6): categories, starters, what makes a valid
 * workflow, which transition a move uses, required fields and resolutions. The schema, commands,
 * the status move job and the editor share them.
 */

/** Every status belongs to one category (3.1). */
export const STATUS_CATEGORIES = ["todo", "in_progress", "done"] as const;
export type StatusCategory = (typeof STATUS_CATEGORIES)[number];

export const CATEGORY_LABELS: Record<StatusCategory, string> = {
  todo: "To do",
  in_progress: "In progress",
  done: "Done",
};

export const MAX_STATUS_NAME = 40;
export const MAX_TRANSITION_NAME = 40;
export const MAX_STATUSES = 50;
export const MAX_TRANSITIONS = 200;

/** Fields a transition can require: the ones that can be empty (D9). Phase 10 adds custom fields. */
export const REQUIRABLE_FIELDS = ["assignee", "dueDate", "labels", "description"] as const;
export type RequirableField = (typeof REQUIRABLE_FIELDS)[number];

export const REQUIRABLE_FIELD_LABELS: Record<RequirableField, string> = {
  assignee: "Assignee",
  dueDate: "Due date",
  labels: "Labels",
  description: "Description",
};

/** A rule may require one more project permission (D8, C2). Browse adds nothing, so it isn't one. */
export const RULE_PERMISSIONS = PROJECT_PERMISSIONS.filter(
  (permission): permission is Exclude<ProjectPermission, "project.browse"> =>
    permission !== "project.browse",
);
export type RulePermission = (typeof RULE_PERMISSIONS)[number];

/** Seeded resolutions, the default first (3.6, C5). Editing them comes with 16.2 (Phase 20). */
export const DEFAULT_RESOLUTIONS = ["Done", "Won't do", "Duplicate", "Cannot reproduce"] as const;
/** The resolution a move into Done gets when none is chosen (D10). */
export const DEFAULT_RESOLUTION_RANK = 1;

/**
 * A workflow as the editor, drafts and version snapshots hold it. A status's `id` is its UUID once
 * published, or `new-N` for one added in a draft. Order of `statuses` is their position.
 */
export type WorkflowDefinition = {
  initial: string;
  statuses: { id: string; name: string; category: StatusCategory }[];
  transitions: {
    from: string | null;
    to: string;
    name: string;
    permission: RulePermission | null;
    requiredFields: RequirableField[];
  }[];
};

const statusRef = z.string().regex(/^(new-\d{1,4}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/);

/** The shape of a definition. Whether it is a valid workflow is `validateWorkflow`'s question. */
export const workflowDefinitionSchema: z.ZodType<WorkflowDefinition> = z.strictObject({
  initial: statusRef,
  statuses: z
    .array(
      z.strictObject({
        id: statusRef,
        name: z.string().max(200),
        category: z.enum(STATUS_CATEGORIES),
      }),
    )
    .max(MAX_STATUSES * 2),
  transitions: z
    .array(
      z.strictObject({
        from: statusRef.nullable(),
        to: statusRef,
        name: z.string().max(200),
        permission: z.enum(RULE_PERMISSIONS).nullable(),
        requiredFields: z.array(z.enum(REQUIRABLE_FIELDS)).max(REQUIRABLE_FIELDS.length),
      }),
    )
    .max(MAX_TRANSITIONS * 2),
});

/** Plain text on one line, without control characters. */
const ONE_LINE = /^[^\p{C}]*$/u;

export function normalizeStatusName(input: string): string | null {
  const name = input.trim();
  if (name.length === 0 || name.length > MAX_STATUS_NAME || !ONE_LINE.test(name)) return null;
  return name;
}

/** A transition name, or "" when blank; null when it isn't one (D7). */
export function normalizeTransitionName(input: string): string | null {
  const name = input.trim();
  if (name.length > MAX_TRANSITION_NAME || !ONE_LINE.test(name)) return null;
  return name;
}

export type WorkflowProblem =
  | { code: "no-statuses" }
  | { code: "too-many-statuses" }
  | { code: "too-many-transitions" }
  | { code: "bad-name"; status: string }
  | { code: "duplicate-name"; status: string }
  | { code: "duplicate-id"; status: string }
  | { code: "missing-category"; category: "todo" | "done" }
  | { code: "bad-initial" }
  | { code: "bad-transition"; index: number }
  | { code: "bad-transition-name"; index: number }
  | { code: "self-transition"; index: number }
  | { code: "duplicate-transition"; index: number }
  | { code: "unreachable"; status: string };

/** Everything wrong with a workflow, checked before publishing (D6). Empty means valid. */
export function validateWorkflow(definition: WorkflowDefinition): WorkflowProblem[] {
  const problems: WorkflowProblem[] = [];
  const { statuses, transitions } = definition;
  if (statuses.length === 0) problems.push({ code: "no-statuses" });
  if (statuses.length > MAX_STATUSES) problems.push({ code: "too-many-statuses" });
  if (transitions.length > MAX_TRANSITIONS) problems.push({ code: "too-many-transitions" });

  const ids = new Set<string>();
  const names = new Set<string>();
  for (const status of statuses) {
    if (ids.has(status.id)) problems.push({ code: "duplicate-id", status: status.id });
    ids.add(status.id);
    const name = normalizeStatusName(status.name);
    if (!name) {
      problems.push({ code: "bad-name", status: status.id });
      continue;
    }
    const folded = name.toLowerCase();
    if (names.has(folded)) problems.push({ code: "duplicate-name", status: status.id });
    names.add(folded);
  }
  for (const category of ["todo", "done"] as const) {
    if (statuses.length > 0 && !statuses.some((status) => status.category === category)) {
      problems.push({ code: "missing-category", category });
    }
  }
  if (!ids.has(definition.initial)) problems.push({ code: "bad-initial" });

  const pairs = new Set<string>();
  transitions.forEach((transition, index) => {
    if ((transition.from !== null && !ids.has(transition.from)) || !ids.has(transition.to)) {
      problems.push({ code: "bad-transition", index });
      return;
    }
    if (normalizeTransitionName(transition.name) === null) {
      problems.push({ code: "bad-transition-name", index });
    }
    if (transition.from === transition.to) problems.push({ code: "self-transition", index });
    const pair = `${transition.from ?? "*"}>${transition.to}`;
    if (pairs.has(pair)) problems.push({ code: "duplicate-transition", index });
    pairs.add(pair);
  });

  if (ids.has(definition.initial)) {
    const reached = reachable(definition);
    for (const status of statuses) {
      if (!reached.has(status.id)) problems.push({ code: "unreachable", status: status.id });
    }
  }
  return problems;
}

/** Statuses an item starting in the initial status can reach. */
function reachable(definition: WorkflowDefinition): Set<string> {
  const reached = new Set([definition.initial]);
  const fromAny = definition.transitions.filter((t) => t.from === null).map((t) => t.to);
  const queue = [definition.initial];
  while (queue.length > 0) {
    const current = queue.shift()!;
    const next = [
      ...fromAny.filter((to) => to !== current),
      ...definition.transitions.filter((t) => t.from === current).map((t) => t.to),
    ];
    for (const to of next) {
      if (!reached.has(to)) {
        reached.add(to);
        queue.push(to);
      }
    }
  }
  return reached;
}

/** What each problem means, for the editor. */
export function describeProblem(problem: WorkflowProblem, definition: WorkflowDefinition): string {
  const name = (id: string) => definition.statuses.find((s) => s.id === id)?.name.trim() || "A status";
  switch (problem.code) {
    case "no-statuses":
      return "Add at least one status.";
    case "too-many-statuses":
      return `A workflow can have at most ${MAX_STATUSES} statuses.`;
    case "too-many-transitions":
      return `A workflow can have at most ${MAX_TRANSITIONS} transitions.`;
    case "bad-name":
      return `Give every status a name of up to ${MAX_STATUS_NAME} characters.`;
    case "duplicate-name":
      return `Two statuses are called "${name(problem.status)}".`;
    case "duplicate-id":
      return "A status appears twice. Reload the editor.";
    case "missing-category":
      return `Add at least one status in the ${CATEGORY_LABELS[problem.category]} category.`;
    case "bad-initial":
      return "Choose the status new items start in.";
    case "bad-transition":
      return `Transition ${problem.index + 1} leads to or from a status that isn't in the workflow.`;
    case "bad-transition-name":
      return `Transition ${problem.index + 1} has a name longer than ${MAX_TRANSITION_NAME} characters.`;
    case "self-transition":
      return `Transition ${problem.index + 1} leads from a status to itself.`;
    case "duplicate-transition":
      return `Transition ${problem.index + 1} repeats another one.`;
    case "unreachable":
      return `Items can never reach "${name(problem.status)}". Add a transition into it.`;
  }
}

/** The starter workflows (3.2, D4). Each has one "from any" transition into every status. */
const STARTER_STATUSES = {
  basic: [
    { name: "To do", category: "todo" },
    { name: "In progress", category: "in_progress" },
    { name: "Done", category: "done" },
  ],
  software: [
    { name: "Backlog", category: "todo" },
    { name: "Selected", category: "todo" },
    { name: "In progress", category: "in_progress" },
    { name: "In review", category: "in_progress" },
    { name: "Done", category: "done" },
  ],
} as const satisfies Record<string, readonly { name: string; category: StatusCategory }[]>;
export type Starter = keyof typeof STARTER_STATUSES;

/** Which starter a project template gets (1.3, D4). */
export const TEMPLATE_STARTERS: Record<ProjectTemplate, Starter> = {
  scrum: "software",
  kanban: "software",
  basic: "basic",
};

export function starterDefinition(starter: Starter): WorkflowDefinition {
  const statuses = STARTER_STATUSES[starter].map((status, index) => ({
    id: `new-${index + 1}`,
    name: status.name,
    category: status.category,
  }));
  return {
    initial: statuses[0].id,
    statuses,
    transitions: statuses.map((status) => ({
      from: null,
      to: status.id,
      name: "",
      permission: null,
      requiredFields: [],
    })),
  };
}

export type TransitionRow = {
  id: string;
  fromStatusId: string | null;
  toStatusId: string;
  name: string;
  permission: RulePermission | null;
  requiredFields: RequirableField[];
};

/**
 * The transition a move from one status to another uses: a direct one first, else a "from any"
 * one (3.4). None for a move to the same status.
 */
export function findTransition<T extends Omit<TransitionRow, "id" | "name" | "permission" | "requiredFields">>(
  transitions: readonly T[],
  fromStatusId: string,
  toStatusId: string,
): T | undefined {
  if (fromStatusId === toStatusId) return undefined;
  return (
    transitions.find((t) => t.fromStatusId === fromStatusId && t.toStatusId === toStatusId) ??
    transitions.find((t) => t.fromStatusId === null && t.toStatusId === toStatusId)
  );
}

/** The moves possible from a status, one per target, direct transitions winning (3.4). */
export function transitionsFrom<T extends Omit<TransitionRow, "name" | "permission" | "requiredFields">>(
  transitions: readonly T[],
  fromStatusId: string,
): T[] {
  const targets = new Map<string, T>();
  for (const t of transitions) {
    if (t.toStatusId === fromStatusId) continue;
    if (t.fromStatusId === fromStatusId) targets.set(t.toStatusId, t);
    else if (t.fromStatusId === null && !targets.has(t.toStatusId)) targets.set(t.toStatusId, t);
  }
  return [...targets.values()];
}

/** The parts of an item a required-field rule looks at. */
export type FieldValues = {
  assigneeUserId: string | null;
  dueDate: string | null;
  labels: readonly string[];
  hasDescription: boolean;
};

/** Required fields that are empty (3.5, C4). */
export function missingFields(required: readonly RequirableField[], item: FieldValues): RequirableField[] {
  return required.filter((field) => {
    switch (field) {
      case "assignee":
        return item.assigneeUserId === null;
      case "dueDate":
        return item.dueDate === null;
      case "labels":
        return item.labels.length === 0;
      case "description":
        return !item.hasDescription;
    }
  });
}

/**
 * The resolution after a move (3.6, D10): set entering Done (the chosen one, else the default),
 * kept between Done statuses unless another is chosen, cleared leaving Done.
 */
export function resolutionAfter(input: {
  to: StatusCategory;
  current: string | null;
  chosen: string | null;
  fallback: string;
}): string | null {
  if (input.to !== "done") return null;
  return input.chosen ?? input.current ?? input.fallback;
}

/** "Move to *status*" when a transition has no name (D7). */
export function transitionLabel(name: string, toStatusName: string): string {
  return name || `Move to ${toStatusName}`;
}

export type WorkflowChanges = {
  statusesAdded: number;
  statusesChanged: number;
  statusesRemoved: string[];
  /** Kept statuses whose category changed, so their items' resolutions may need fixing. */
  recategorized: string[];
  transitionsAdded: number;
  transitionsRemoved: number;
};

const transitionKey = (t: WorkflowDefinition["transitions"][number]) =>
  JSON.stringify([t.from, t.to, t.name.trim(), t.permission, [...t.requiredFields].sort()]);

/** What publishing a draft over the published workflow changes (D13, D16). */
export function diffWorkflow(published: WorkflowDefinition, draft: WorkflowDefinition): WorkflowChanges {
  const before = new Map(published.statuses.map((status, index) => [status.id, { ...status, index }]));
  const after = new Set(draft.statuses.map((status) => status.id));
  let statusesChanged = 0;
  const recategorized: string[] = [];
  draft.statuses.forEach((status, index) => {
    const old = before.get(status.id);
    if (!old) return;
    if (old.category !== status.category) recategorized.push(status.id);
    const wasInitial = published.initial === status.id;
    const isInitial = draft.initial === status.id;
    if (
      old.name !== status.name.trim() ||
      old.category !== status.category ||
      old.index !== index ||
      wasInitial !== isInitial
    ) {
      statusesChanged += 1;
    }
  });
  const oldTransitions = new Set(published.transitions.map(transitionKey));
  const newTransitions = new Set(draft.transitions.map(transitionKey));
  return {
    statusesAdded: draft.statuses.filter((status) => !before.has(status.id)).length,
    statusesChanged,
    statusesRemoved: published.statuses.filter((s) => !after.has(s.id)).map((s) => s.id),
    recategorized,
    transitionsAdded: [...newTransitions].filter((key) => !oldTransitions.has(key)).length,
    transitionsRemoved: [...oldTransitions].filter((key) => !newTransitions.has(key)).length,
  };
}

/** Items moved by one batch of the status move job (D14). */
export const STATUS_MOVE_BATCH = 200;
