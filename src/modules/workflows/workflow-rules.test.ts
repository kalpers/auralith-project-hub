import { describe, expect, it } from "vitest";

import {
  diffWorkflow,
  findTransition,
  missingFields,
  normalizeStatusName,
  normalizeTransitionName,
  resolutionAfter,
  starterDefinition,
  TEMPLATE_STARTERS,
  transitionLabel,
  transitionsFrom,
  validateWorkflow,
  workflowDefinitionSchema,
  type WorkflowDefinition,
} from "./workflow-rules";

const t = (from: string | null, to: string, extra: Partial<WorkflowDefinition["transitions"][number]> = {}) => ({
  from,
  to,
  name: "",
  permission: null,
  requiredFields: [],
  ...extra,
});

/** To do -> Doing -> Done, with a way back. */
function simple(): WorkflowDefinition {
  return {
    initial: "new-1",
    statuses: [
      { id: "new-1", name: "To do", category: "todo" },
      { id: "new-2", name: "Doing", category: "in_progress" },
      { id: "new-3", name: "Done", category: "done" },
    ],
    transitions: [t("new-1", "new-2"), t("new-2", "new-3"), t("new-3", "new-1")],
  };
}

const codes = (definition: WorkflowDefinition) => validateWorkflow(definition).map((p) => p.code);

describe("starters (3.2, D4)", () => {
  it("gives Scrum and Kanban the Software starter, Basic the Basic one", () => {
    expect(TEMPLATE_STARTERS).toEqual({ scrum: "software", kanban: "software", basic: "basic" });
  });

  it("lists the approved statuses, starting in the first, each reachable from any status", () => {
    const software = starterDefinition("software");
    expect(software.statuses.map((s) => [s.name, s.category])).toEqual([
      ["Backlog", "todo"],
      ["Selected", "todo"],
      ["In progress", "in_progress"],
      ["In review", "in_progress"],
      ["Done", "done"],
    ]);
    const basic = starterDefinition("basic");
    expect(basic.statuses.map((s) => [s.name, s.category])).toEqual([
      ["To do", "todo"],
      ["In progress", "in_progress"],
      ["Done", "done"],
    ]);
    for (const starter of [software, basic]) {
      expect(starter.initial).toBe(starter.statuses[0].id);
      expect(starter.transitions).toEqual(starter.statuses.map((s) => t(null, s.id)));
      expect(validateWorkflow(starter)).toEqual([]);
      expect(workflowDefinitionSchema.parse(starter)).toEqual(starter);
    }
  });
});

describe("validating a workflow (D6)", () => {
  it("accepts a simple one", () => {
    expect(validateWorkflow(simple())).toEqual([]);
  });

  it("needs statuses, a To do and a Done", () => {
    expect(codes({ initial: "new-1", statuses: [], transitions: [] })).toEqual(["no-statuses", "bad-initial"]);
    const noDone = simple();
    noDone.statuses[2].category = "in_progress";
    expect(codes(noDone)).toEqual(["missing-category"]);
    const noTodo = simple();
    noTodo.statuses[0].category = "in_progress";
    expect(validateWorkflow(noTodo)).toEqual([{ code: "missing-category", category: "todo" }]);
  });

  it("limits statuses to 50 and transitions to 200", () => {
    const many = simple();
    for (let i = 4; i <= 51; i += 1) {
      many.statuses.push({ id: `new-${i}`, name: `S${i}`, category: "todo" });
      many.transitions.push(t(null, `new-${i}`));
    }
    expect(codes(many)).toEqual(["too-many-statuses"]);
    const busy = simple();
    for (let i = 0; i < 198; i += 1) busy.transitions.push(t("new-1", "new-3", { name: `x${i}` }));
    expect(codes(busy)).toContain("too-many-transitions");
  });

  it("refuses blank, long, control-character and repeated names, without regard to case", () => {
    const bad = simple();
    bad.statuses[1].name = "  ";
    expect(codes(bad)).toEqual(["bad-name"]);
    bad.statuses[1].name = "x".repeat(41);
    expect(codes(bad)).toEqual(["bad-name"]);
    bad.statuses[1].name = "a\u0007b";
    expect(codes(bad)).toEqual(["bad-name"]);
    bad.statuses[1].name = " to DO ";
    expect(codes(bad)).toEqual(["duplicate-name"]);
  });

  it("needs a live initial status", () => {
    const bad = simple();
    bad.initial = "new-9";
    expect(codes(bad)).toEqual(["bad-initial"]);
  });

  it("refuses transitions to missing statuses, to themselves, repeated, or with long names", () => {
    const bad = simple();
    bad.transitions.push(t("new-1", "new-9"));
    bad.transitions.push(t("new-2", "new-2"));
    bad.transitions.push(t("new-1", "new-2"));
    bad.transitions.push(t("new-3", "new-2", { name: "y".repeat(41) }));
    expect(validateWorkflow(bad)).toEqual([
      { code: "bad-transition", index: 3 },
      { code: "self-transition", index: 4 },
      { code: "duplicate-transition", index: 5 },
      { code: "bad-transition-name", index: 6 },
    ]);
    const twoAny = simple();
    twoAny.transitions.push(t(null, "new-2"), t(null, "new-2"));
    expect(codes(twoAny)).toEqual(["duplicate-transition"]);
  });

  it("finds statuses items can never reach, through direct and from-any transitions", () => {
    const cut = simple();
    cut.transitions = [t("new-1", "new-2")];
    expect(validateWorkflow(cut)).toEqual([{ code: "unreachable", status: "new-3" }]);
    cut.transitions.push(t(null, "new-3"));
    expect(validateWorkflow(cut)).toEqual([]);
    // From any leads out of the initial status too.
    expect(validateWorkflow({ ...cut, transitions: [t(null, "new-2"), t("new-2", "new-3")] })).toEqual([]);
  });

  it("refuses unknown shapes in a definition", () => {
    expect(workflowDefinitionSchema.safeParse({ ...simple(), extra: 1 }).success).toBe(false);
    expect(
      workflowDefinitionSchema.safeParse({ ...simple(), initial: "'; drop table x" }).success,
    ).toBe(false);
    const badField = simple() as unknown as { transitions: { requiredFields: string[] }[] };
    badField.transitions[0].requiredFields = ["summary"];
    expect(workflowDefinitionSchema.safeParse(badField).success).toBe(false);
    const browse = simple() as unknown as { transitions: { permission: string }[] };
    browse.transitions[0].permission = "project.browse";
    expect(workflowDefinitionSchema.safeParse(browse).success).toBe(false);
  });
});

describe("names", () => {
  it("trims status and transition names, and allows a blank transition name", () => {
    expect(normalizeStatusName("  Ready ")).toBe("Ready");
    expect(normalizeStatusName("")).toBeNull();
    expect(normalizeTransitionName("  ")).toBe("");
    expect(normalizeTransitionName("Start work")).toBe("Start work");
    expect(normalizeTransitionName("z".repeat(41))).toBeNull();
    expect(transitionLabel("", "Done")).toBe("Move to Done");
    expect(transitionLabel("Finish", "Done")).toBe("Finish");
  });
});

describe("which transition a move uses (3.4, D11)", () => {
  const rows = [
    { id: "a", fromStatusId: "s1", toStatusId: "s2" },
    { id: "b", fromStatusId: null, toStatusId: "s2" },
    { id: "c", fromStatusId: null, toStatusId: "s3" },
    { id: "d", fromStatusId: null, toStatusId: "s1" },
  ];

  it("prefers a direct transition, then from any, and none to the same status", () => {
    expect(findTransition(rows, "s1", "s2")?.id).toBe("a");
    expect(findTransition(rows, "s3", "s2")?.id).toBe("b");
    expect(findTransition(rows, "s1", "s3")?.id).toBe("c");
    expect(findTransition(rows, "s1", "s1")).toBeUndefined();
    expect(findTransition(rows, "s2", "s4")).toBeUndefined();
  });

  it("lists one move per target from a status", () => {
    expect(transitionsFrom(rows, "s1").map((r) => r.id).sort()).toEqual(["a", "c"]);
    expect(transitionsFrom(rows, "s2").map((r) => r.id).sort()).toEqual(["c", "d"]);
  });
});

describe("required fields (3.5, C4)", () => {
  const empty = { assigneeUserId: null, dueDate: null, labels: [], hasDescription: false };
  const full = { assigneeUserId: "u", dueDate: "2027-01-01", labels: ["x"], hasDescription: true };

  it("lists the required fields that are empty", () => {
    expect(missingFields(["assignee", "dueDate", "labels", "description"], empty)).toEqual([
      "assignee",
      "dueDate",
      "labels",
      "description",
    ]);
    expect(missingFields(["assignee", "dueDate", "labels", "description"], full)).toEqual([]);
    expect(missingFields([], empty)).toEqual([]);
  });
});

describe("resolutions (3.6, D10)", () => {
  it("sets one entering Done, the chosen or the default", () => {
    expect(resolutionAfter({ to: "done", current: null, chosen: null, fallback: "D" })).toBe("D");
    expect(resolutionAfter({ to: "done", current: null, chosen: "W", fallback: "D" })).toBe("W");
  });

  it("keeps it between Done statuses unless another is chosen", () => {
    expect(resolutionAfter({ to: "done", current: "W", chosen: null, fallback: "D" })).toBe("W");
    expect(resolutionAfter({ to: "done", current: "W", chosen: "X", fallback: "D" })).toBe("X");
  });

  it("clears it leaving Done", () => {
    expect(resolutionAfter({ to: "todo", current: "W", chosen: null, fallback: "D" })).toBeNull();
    expect(resolutionAfter({ to: "in_progress", current: "W", chosen: "X", fallback: "D" })).toBeNull();
  });
});

describe("what publishing changes (D13, D16)", () => {
  const ids = {
    initial: "11111111-1111-4111-8111-111111111111",
    statuses: [
      { id: "11111111-1111-4111-8111-111111111111", name: "To do", category: "todo" as const },
      { id: "22222222-2222-4222-8222-222222222222", name: "Doing", category: "in_progress" as const },
      { id: "33333333-3333-4333-8333-333333333333", name: "Done", category: "done" as const },
    ],
    transitions: [t(null, "11111111-1111-4111-8111-111111111111"), t(null, "33333333-3333-4333-8333-333333333333")],
  };

  it("counts nothing for an unchanged workflow", () => {
    expect(diffWorkflow(ids, structuredClone(ids))).toEqual({
      statusesAdded: 0,
      statusesChanged: 0,
      statusesRemoved: [],
      recategorized: [],
      transitionsAdded: 0,
      transitionsRemoved: 0,
    });
  });

  it("counts added, renamed, moved, recategorized and removed statuses and changed transitions", () => {
    const draft = structuredClone(ids);
    draft.statuses = [
      { ...ids.statuses[2], category: "in_progress" },
      { ...ids.statuses[0], name: "Ready" },
      { id: "new-1", name: "Checked", category: "done" },
    ];
    draft.transitions = [t(null, "11111111-1111-4111-8111-111111111111"), t(null, "new-1")];
    expect(diffWorkflow(ids, draft)).toEqual({
      statusesAdded: 1,
      statusesChanged: 2,
      statusesRemoved: ["22222222-2222-4222-8222-222222222222"],
      recategorized: ["33333333-3333-4333-8333-333333333333"],
      transitionsAdded: 1,
      transitionsRemoved: 1,
    });
  });

  it("counts a new initial status as a change, and a changed rule as a replaced transition", () => {
    const draft = structuredClone(ids);
    draft.initial = ids.statuses[1].id;
    draft.transitions[0] = { ...draft.transitions[0], requiredFields: ["assignee"] };
    const changes = diffWorkflow(ids, draft);
    expect(changes.statusesChanged).toBe(2);
    expect([changes.transitionsAdded, changes.transitionsRemoved]).toEqual([1, 1]);
  });
});
