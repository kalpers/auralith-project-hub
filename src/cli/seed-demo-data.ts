import { randomUUID } from "node:crypto";

import { and, eq, sql } from "drizzle-orm";

import { loadLocalEnv } from "../config/tooling-env";
import { closeDatabase, getDatabase, type Database } from "../db";
import {
  itemTypes,
  organizations,
  priorities,
  projects,
  sbuMemberships,
  sbus,
  sprints,
  users,
  workflows,
  workflowStatuses,
  workItems,
} from "../db/schema";
import { logger } from "../infrastructure/logging/logger";
import { withTransaction } from "../infrastructure/transactions/with-transaction";
import { addComment } from "../modules/comments/comments";
import { addGadget, createDashboard } from "../modules/dashboards/dashboards";
import { hashPassword } from "../modules/auth/password-hash";
import { createSession, resolveSession } from "../modules/auth/sessions";
import type { Actor } from "../modules/permissions/authorize";
import { createComponent, createVersion } from "../modules/releases/releases";
import { logWork } from "../modules/time-tracking/work-logs";
import { createSprint, startSprint } from "../modules/sprints/sprints";
import { createItem } from "../modules/work-items/work-items";
import { completeSprint } from "../workflows/complete-sprint";
import { releaseVersion } from "../workflows/release-version";
import { transitionItem } from "../workflows/transition-item";

import { addDays, timestampWithin } from "./demo-data/dates";
import {
  KNOWLEDGE_HUB_BACKLOG_PHASES,
  KNOWLEDGE_HUB_COMPLETED_SPRINT_GROUPS,
  KNOWLEDGE_HUB_COMPONENTS,
  KNOWLEDGE_HUB_PHASES,
} from "./demo-data/knowledge-hub-roadmap";
import {
  ACTIVE_PHASE as PROJECT_HUB_ACTIVE_PHASE,
  BACKLOG_PHASES as PROJECT_HUB_BACKLOG_PHASES,
  COMPLETED_SPRINT_GROUPS as PROJECT_HUB_COMPLETED_SPRINT_GROUPS,
  COMPONENTS as PROJECT_HUB_COMPONENTS,
  PHASES as PROJECT_HUB_PHASES,
  type DemoItem,
  type DemoItemType,
  type DemoPhase,
} from "./demo-data/roadmap";
import { DEMO_PASSWORD, DEMO_PEOPLE, ENGINEERS } from "./demo-data/roster";

const KNOWLEDGE_HUB = process.argv.includes("--knowledge-hub");
const PROJECT_NAME = KNOWLEDGE_HUB ? "Auralith Knowledge Hub" : "Auralith Project Hub";
const PHASES = KNOWLEDGE_HUB ? KNOWLEDGE_HUB_PHASES : PROJECT_HUB_PHASES;
const COMPONENTS = KNOWLEDGE_HUB ? KNOWLEDGE_HUB_COMPONENTS : PROJECT_HUB_COMPONENTS;
const COMPLETED_SPRINT_GROUPS = KNOWLEDGE_HUB
  ? KNOWLEDGE_HUB_COMPLETED_SPRINT_GROUPS
  : PROJECT_HUB_COMPLETED_SPRINT_GROUPS;
const BACKLOG_PHASES = KNOWLEDGE_HUB ? KNOWLEDGE_HUB_BACKLOG_PHASES : PROJECT_HUB_BACKLOG_PHASES;
const ACTIVE_PHASE = KNOWLEDGE_HUB ? null : PROJECT_HUB_ACTIVE_PHASE;
/** Today, for the demo's purposes: nothing backdated goes past this day. */
const TODAY = "2026-12-06";
/** When the active sprint (Phase 17) started; it runs two weeks, past today. */
const ACTIVE_START = KNOWLEDGE_HUB ? null : "2026-12-01";
const ACTIVE_END = ACTIVE_START ? addDays(ACTIVE_START, 13) : null;
const LAST_COMPLETED_END = ACTIVE_START ? addDays(ACTIVE_START, -1) : "2026-11-30";

const PRIORITY_CYCLE = ["High", "Medium", "Medium", "Low", "Highest"] as const;
const ESTIMATE_CYCLE = [1, 2, 3, 5, 8] as const;
const DURATION_CYCLE_MINUTES = [60, 90, 120, 180, 240] as const;
const COMMENT_BODIES = [
  "Looks good — tested locally and it matches what we agreed on.",
  "Left a couple of small suggestions, nothing blocking.",
  "Verified this against the permission matrix tests before merging.",
  "Nice catch on the edge case here, thanks for digging in.",
  "This closes out the last gap we found in review.",
];

type DemoUser = typeof users.$inferSelect;

type Ctx = {
  db: Database;
  organizationId: string;
  project: typeof projects.$inferSelect;
  actors: Map<string, Actor>;
  peopleByKey: Map<string, DemoUser>;
  typeIdByBuiltIn: Map<string, string>;
  priorityIdByName: Map<string, string>;
  componentIds: Map<string, string>;
  statusIdByName: Map<string, string>;
  initialStatusId: string;
  /** A running count, for round-robin assignment and varied priorities/estimates. */
  seq: { n: number };
};

type BuiltItem = {
  itemId: string;
  kind: "standard" | "subtask";
  type: DemoItemType;
  assigneeKey: string;
  /** Whether it moved past the initial status — only these get comments and time logs. */
  started: boolean;
  createdAt: Date;
  updatedAt: Date;
};

function doc(text: string) {
  return { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] };
}

async function actorFor(db: Database, user: { id: string; organizationId: string }): Promise<Actor> {
  const token = await withTransaction(db, (tx) => createSession(tx, user));
  const live = await resolveSession(db, token);
  if (!live) throw new Error("Could not start a demo session");
  return { ...live, requestId: randomUUID() };
}

function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** A representative created/updated time for an item, spread across its sprint's date range. */
function spread(
  range: { start: string; end: string } | null,
  index: number,
  count: number,
  advanced: boolean,
): { createdAt: Date; updatedAt: Date } {
  const place = (index + 1) / (count + 1);
  if (!range) {
    const created = timestampWithin(addDays(TODAY, -10), TODAY, place);
    return { createdAt: created, updatedAt: created };
  }
  const createdAt = timestampWithin(range.start, range.end, 0.05 + 0.3 * place);
  if (!advanced) return { createdAt, updatedAt: createdAt };
  const updatedAt = timestampWithin(range.start, range.end, 0.6 + 0.35 * place);
  return { createdAt, updatedAt };
}

function pickEngineer(ctx: Ctx): string {
  return ENGINEERS[ctx.seq.n % ENGINEERS.length];
}

function pickPriorityId(ctx: Ctx): string {
  return ctx.priorityIdByName.get(PRIORITY_CYCLE[ctx.seq.n % PRIORITY_CYCLE.length])!;
}

function pickEstimate(ctx: Ctx): number {
  return ESTIMATE_CYCLE[ctx.seq.n % ESTIMATE_CYCLE.length];
}

type ItemStatus = "Backlog" | "Selected" | "In progress" | "In review" | "Done";

type PhaseConfig = {
  sprintId: string | null;
  versionId: string | null;
  /** The sprint's calendar range for backdating, or null for backlog items (no sprint). */
  range: { start: string; end: string } | null;
  epicStatus: ItemStatus;
  statusFor: (item: DemoItem, index: number) => ItemStatus;
};

/** Creates one phase's epic and its stories, tasks, bugs and subtasks, as the real commands would. */
async function buildPhase(ctx: Ctx, phase: DemoPhase, config: PhaseConfig): Promise<BuiltItem[]> {
  const { db } = ctx;
  const epicActor = ctx.actors.get("priya")!;
  const { itemId: epicId } = await createItem(db, epicActor, {
    projectId: ctx.project.id,
    itemTypeId: ctx.typeIdByBuiltIn.get("epic")!,
    summary: `Phase ${phase.number} — ${phase.name}`,
    description: doc(`Tracks the work for Phase ${phase.number}: ${phase.name}.`),
    priorityId: ctx.priorityIdByName.get("Medium")!,
    assigneeUserId: null,
    labels: [`phase-${phase.number}`],
    dueDate: null,
    parentId: null,
    restriction: null,
    requestKey: randomUUID(),
  });

  const built: BuiltItem[] = [];
  const epicTimes = spread(config.range, -1, phase.items.length, config.epicStatus !== "Backlog");
  if (config.epicStatus !== "Backlog") {
    await transitionItem(db, epicActor, {
      itemId: epicId,
      shownStatusId: ctx.initialStatusId,
      toStatusId: ctx.statusIdByName.get(config.epicStatus)!,
      resolutionId: null,
      requestKey: randomUUID(),
    });
  }
  built.push({
    itemId: epicId,
    kind: "standard",
    type: "story",
    assigneeKey: "priya",
    started: config.epicStatus !== "Backlog",
    ...epicTimes,
  });

  for (const [index, item] of phase.items.entries()) {
    ctx.seq.n += 1;
    const assigneeKey = item.type === "bug" ? "hana" : pickEngineer(ctx);
    const reporterKey = item.type === "task" ? assigneeKey : "priya";
    const reporterActor = ctx.actors.get(reporterKey)!;
    const assignee = ctx.peopleByKey.get(assigneeKey)!;
    const targetStatus = config.statusFor(item, index);

    const { itemId } = await createItem(db, reporterActor, {
      projectId: ctx.project.id,
      itemTypeId: ctx.typeIdByBuiltIn.get(item.type)!,
      summary: item.summary,
      description: doc(`${item.summary}.`),
      priorityId: pickPriorityId(ctx),
      assigneeUserId: assignee.id,
      labels: [`phase-${phase.number}`],
      dueDate: null,
      parentId: epicId,
      restriction: null,
      estimate: pickEstimate(ctx),
      requestKey: randomUUID(),
      ...(config.sprintId ? { sprintId: config.sprintId } : {}),
      ...(item.component ? { components: [ctx.componentIds.get(item.component)!] } : {}),
      ...(config.versionId ? { fixVersions: [config.versionId] } : {}),
    });

    if (targetStatus !== "Backlog") {
      await transitionItem(db, ctx.actors.get(assigneeKey)!, {
        itemId,
        shownStatusId: ctx.initialStatusId,
        toStatusId: ctx.statusIdByName.get(targetStatus)!,
        resolutionId: null,
        requestKey: randomUUID(),
      });
    }

    const times = spread(config.range, index, phase.items.length, targetStatus !== "Backlog");
    built.push({
      itemId,
      kind: "standard",
      type: item.type,
      assigneeKey,
      started: targetStatus !== "Backlog",
      ...times,
    });

    if (item.subtask) {
      const hana = ctx.actors.get("hana")!;
      const { itemId: subtaskId } = await createItem(db, hana, {
        projectId: ctx.project.id,
        itemTypeId: ctx.typeIdByBuiltIn.get("subtask")!,
        summary: item.subtask,
        description: null,
        priorityId: ctx.priorityIdByName.get("Medium")!,
        assigneeUserId: ctx.peopleByKey.get("hana")!.id,
        labels: [`phase-${phase.number}`],
        dueDate: null,
        parentId: itemId,
        restriction: null,
        requestKey: randomUUID(),
      });
      if (targetStatus !== "Backlog") {
        await transitionItem(db, hana, {
          itemId: subtaskId,
          shownStatusId: ctx.initialStatusId,
          toStatusId: ctx.statusIdByName.get(targetStatus)!,
          resolutionId: null,
          requestKey: randomUUID(),
        });
      }
      built.push({
        itemId: subtaskId,
        kind: "subtask",
        type: "task",
        assigneeKey: "hana",
        started: targetStatus !== "Backlog",
        ...times,
      });
    }
  }

  return built;
}

/** Backdates a completed/active sprint's calendar timestamps to its real range. These columns
 * aren't append-only for the runtime role (`src/db/roles.ts`), so direct updates are safe. */
async function backdateSprint(
  db: Database,
  sprintId: string,
  range: { start: string; end: string },
  completed: boolean,
): Promise<void> {
  const createdAt = timestampWithin(range.start, range.start, 0);
  const startedAt = timestampWithin(range.start, range.start, 0.2);
  await db
    .update(sprints)
    .set({
      createdAt,
      startedAt,
      ...(completed ? { completedAt: timestampWithin(range.end, range.end, 0.8) } : {}),
    })
    .where(eq(sprints.id, sprintId));
}

/** Backdates the mutable timestamp columns a sprint's work would really have had. These tables
 * aren't append-only for the runtime role (`src/db/roles.ts`), so direct updates are safe. */
async function backdateItems(db: Database, items: readonly BuiltItem[]): Promise<void> {
  for (const item of items) {
    await db
      .update(workItems)
      .set({ createdAt: item.createdAt, updatedAt: item.updatedAt, statusChangedAt: item.updatedAt })
      .where(eq(workItems.id, item.itemId));
  }
}

/** Adds a comment and a time log to roughly every fourth item that has started, by a mix of
 * teammates. Commenting and logging work touch the item, so this runs before `backdateItems`,
 * which has the final say on its timestamps. */
async function addActivity(ctx: Ctx, items: readonly BuiltItem[]): Promise<void> {
  const candidates = items.filter((item) => item.kind === "standard" && item.started);
  for (const [index, item] of candidates.entries()) {
    if (index % 4 !== 0) continue;
    const suggested = ENGINEERS[(index + 2) % ENGINEERS.length];
    const commenterKey = suggested === item.assigneeKey ? "priya" : suggested;
    const commenter = ctx.actors.get(commenterKey)!;
    await addComment(ctx.db, commenter, {
      itemId: item.itemId,
      replyToId: null,
      body: doc(COMMENT_BODIES[index % COMMENT_BODIES.length]),
      requestKey: randomUUID(),
    });
    await logTimeFor(ctx, item, index);
  }
}

async function logTimeFor(ctx: Ctx, item: BuiltItem, index: number): Promise<void> {
  const assignee = ctx.actors.get(item.assigneeKey)!;
  const workDate = isoDate(item.updatedAt) <= TODAY ? isoDate(item.updatedAt) : TODAY;
  await logWork(ctx.db, assignee, {
    itemId: item.itemId,
    workDate,
    minutes: DURATION_CYCLE_MINUTES[index % DURATION_CYCLE_MINUTES.length],
    note: "Implemented and tested.",
    remaining: { kind: "leave" },
    requestKey: randomUUID(),
  });
}

async function run(db: Database): Promise<void> {
  const [organization] = await db.select().from(organizations).limit(1);
  if (!organization) throw new Error('No organization found. Run "npm run db:seed" first.');

  const [sbu] = await db
    .select()
    .from(sbus)
    .where(and(eq(sbus.organizationId, organization.id), sql`lower(${sbus.name}) = 'north america'`));
  if (!sbu) throw new Error('SBU "North America" was not found. Create it first.');

  const [project] = await db
    .select()
    .from(projects)
    .where(and(eq(projects.sbuId, sbu.id), sql`lower(${projects.name}) = ${PROJECT_NAME.toLowerCase()}`));
  if (!project) {
    throw new Error(`Project "${PROJECT_NAME}" was not found in SBU "North America". Create it first.`);
  }

  const [{ existing }] = await db
    .select({ existing: sql<number>`count(*)::int` })
    .from(workItems)
    .where(eq(workItems.projectId, project.id));
  if (existing > 0) {
    logger.info(`${PROJECT_NAME} already has work items; demo seed refuses to add more`);
    return;
  }

  const [lead] = await db.select().from(users).where(eq(users.id, project.leadUserId));
  if (!lead) throw new Error("The project's lead user was not found.");

  logger.info(`Seeding demo data for ${PROJECT_NAME}`);

  // People: the existing lead, plus a fictional team, all active with a shared demo password.
  const passwordHash = await hashPassword(DEMO_PASSWORD);
  const peopleByKey = new Map<string, DemoUser>();
  for (const person of DEMO_PEOPLE) {
    const [inserted] = await db
      .insert(users)
      .values({ organizationId: organization.id, email: person.email, name: person.name, status: "active", passwordHash })
      .onConflictDoNothing({ target: users.email })
      .returning();
    const row = inserted ?? (await db.select().from(users).where(eq(users.email, person.email)))[0];
    peopleByKey.set(person.key, row);
    await db
      .insert(sbuMemberships)
      .values({ organizationId: organization.id, sbuId: sbu.id, userId: row.id, role: person.sbuAdmin ? "admin" : "member" })
      .onConflictDoNothing();
  }

  const actors = new Map<string, Actor>();
  actors.set("kneale", await actorFor(db, lead));
  for (const [key, row] of peopleByKey) actors.set(key, await actorFor(db, row));
  const knealeActor = actors.get("kneale")!;

  const typeRows = await db.select().from(itemTypes).where(eq(itemTypes.organizationId, organization.id));
  const typeIdByBuiltIn = new Map(typeRows.filter((row) => row.builtIn).map((row) => [row.builtIn as string, row.id]));
  const priorityRows = await db.select().from(priorities).where(eq(priorities.organizationId, organization.id));
  const priorityIdByName = new Map(priorityRows.map((row) => [row.name, row.id]));

  const [workflowRow] = await db.select().from(workflows).where(eq(workflows.projectId, project.id));
  const statusRows = await db.select().from(workflowStatuses).where(eq(workflowStatuses.workflowId, workflowRow.id));
  const statusIdByName = new Map(statusRows.map((row) => [row.name, row.id]));
  const initialStatusId = statusRows.find((row) => row.isInitial)!.id;

  const componentIds = new Map<string, string>();
  for (const component of COMPONENTS) {
    const { componentId } = await createComponent(db, knealeActor, {
      projectId: project.id,
      details: { name: component.name, description: component.description, defaultAssigneeUserId: null },
    });
    componentIds.set(component.key, componentId);
  }

  const ctx: Ctx = {
    db,
    organizationId: organization.id,
    project,
    actors,
    peopleByKey,
    typeIdByBuiltIn,
    priorityIdByName,
    componentIds,
    statusIdByName,
    initialStatusId,
    seq: { n: 0 },
  };

  // The 8 completed sprints, each with a released version, oldest first, ending just before the
  // active sprint starts.
  const sprintDates: { start: string; end: string }[] = new Array(COMPLETED_SPRINT_GROUPS.length);
  {
    let cursorEnd = LAST_COMPLETED_END;
    for (let i = COMPLETED_SPRINT_GROUPS.length - 1; i >= 0; i -= 1) {
      const end = cursorEnd;
      const start = addDays(end, -13);
      sprintDates[i] = { start, end };
      cursorEnd = addDays(start, -1);
    }
  }

  const allBuilt: BuiltItem[] = [];
  for (const [groupIndex, phaseNumbers] of COMPLETED_SPRINT_GROUPS.entries()) {
    const range = sprintDates[groupIndex];
    const phases = phaseNumbers.map((number) => PHASES.find((phase) => phase.number === number)!);
    const label = phases.map((phase) => phase.name).join(" & ");

    const { sprintId } = await createSprint(db, knealeActor, { projectId: project.id, name: `Sprint ${groupIndex + 1}` });
    await startSprint(db, knealeActor, {
      sprintId,
      expectedVersion: 1,
      details: { name: `Sprint ${groupIndex + 1}`, goal: label, startDate: range.start, endDate: range.end },
      requestKey: randomUUID(),
    });

    const { versionId } = await createVersion(db, knealeActor, {
      projectId: project.id,
      details: {
        name: `v0.${groupIndex + 1}`,
        description: `Phases ${phaseNumbers.join(" and ")}: ${label}.`,
        startDate: range.start,
        releaseDate: range.end,
      },
    });

    for (const phase of phases) {
      const built = await buildPhase(ctx, phase, {
        sprintId,
        versionId,
        range,
        epicStatus: "Done",
        statusFor: () => "Done",
      });
      allBuilt.push(...built);
    }

    await completeSprint(db, knealeActor, {
      sprintId,
      expectedVersion: 2,
      destination: { kind: "backlog" },
      requestKey: randomUUID(),
    });
    await releaseVersion(db, knealeActor, {
      versionId,
      expectedVersion: 1,
      releaseDate: range.end,
      moveTo: null,
      requestKey: randomUUID(),
    });

    await backdateSprint(db, sprintId, range, true);
  }

  logger.info("Completed sprints seeded");

  // The Project Hub dataset has an active phase. The Knowledge Hub source documents show all
  // completed work through Phase 18, so it intentionally has no active sprint.
  if (ACTIVE_PHASE !== null && ACTIVE_START !== null && ACTIVE_END !== null) {
    const activePhase = PHASES.find((phase) => phase.number === ACTIVE_PHASE)!;
    const { sprintId: activeSprintId } = await createSprint(db, knealeActor, {
      projectId: project.id,
      name: `Sprint ${COMPLETED_SPRINT_GROUPS.length + 1}`,
    });
    await startSprint(db, knealeActor, {
      sprintId: activeSprintId,
      expectedVersion: 1,
      details: {
        name: `Sprint ${COMPLETED_SPRINT_GROUPS.length + 1}`,
        goal: activePhase.name,
        startDate: ACTIVE_START,
        endDate: ACTIVE_END,
      },
      requestKey: randomUUID(),
    });
    const { versionId: nextVersionId } = await createVersion(db, knealeActor, {
      projectId: project.id,
      details: { name: "Next", description: "Work planned after the current sprint.", startDate: null, releaseDate: null },
    });
    const activeStatuses = ["In progress", "In review", "Selected", "Backlog", "Backlog", "Selected"] as const;
    const activeBuilt = await buildPhase(ctx, activePhase, {
      sprintId: activeSprintId,
      versionId: nextVersionId,
      range: { start: ACTIVE_START, end: TODAY },
      epicStatus: "In progress",
      statusFor: (_item, index) => activeStatuses[index],
    });
    allBuilt.push(...activeBuilt);
    await backdateSprint(db, activeSprintId, { start: ACTIVE_START, end: ACTIVE_END }, false);

    logger.info("Active sprint seeded");
  }

  // Backlog-only epics for phases not yet built, with no sprint and no fix version.
  for (const number of BACKLOG_PHASES) {
    const phase = PHASES.find((candidate) => candidate.number === number)!;
    await buildPhase(ctx, phase, {
      sprintId: null,
      versionId: null,
      range: null,
      epicStatus: "Backlog",
      statusFor: () => "Backlog",
    });
  }

  logger.info("Backlog items seeded");

  await addActivity(ctx, allBuilt);
  await backdateItems(db, allBuilt);

  logger.info("Comments and time logs added");

  // A starter dashboard for the project.
  const dashboardId = await createDashboard(db, knealeActor, {
    name: `${PROJECT_NAME} overview`,
    description: "Sprint health, status mix and recent activity.",
    layout: 3,
  });
  let dashboardVersion = 1;
  const gadgets: { type: string; settings: unknown }[] = [
    { type: "sprint-burndown", settings: { projectId: project.id, unit: "estimate" } },
    { type: "count-by-field", settings: { source: { kind: "project", projectId: project.id }, field: "status", chart: "pie" } },
    { type: "activity", settings: { source: { kind: "projects", projectIds: [project.id] } } },
    { type: "assigned-to-me", settings: {} },
  ];
  for (const gadget of gadgets) {
    await addGadget(db, knealeActor, { dashboardId, type: gadget.type, settings: gadget.settings, expectedVersion: dashboardVersion });
    dashboardVersion += 1;
  }

  logger.info("Dashboard seeded");

  process.stdout.write(`\nDemo data seeded for ${PROJECT_NAME}.\n`);
  process.stdout.write(`Shared demo password: ${DEMO_PASSWORD}\n`);
  process.stdout.write("Demo sign-ins:\n");
  for (const person of DEMO_PEOPLE) process.stdout.write(`  ${person.name} <${person.email}>\n`);
}

async function main() {
  loadLocalEnv();
  const db = getDatabase();
  try {
    await run(db);
  } finally {
    await closeDatabase();
  }
}

main().catch((error: unknown) => {
  process.exitCode = 1;
  logger.error("Seeding demo data failed", { error });
});
