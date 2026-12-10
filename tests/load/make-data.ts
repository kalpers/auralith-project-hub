import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { parseArgs } from "node:util";

import { and, asc, eq, isNull } from "drizzle-orm";

import { getEnv } from "../../src/config/env";
import { loadLocalEnv, postgresTool, switchToLoadDatabase } from "../../src/config/tooling-env";
import { closeDatabase, getDatabase } from "../../src/db";
import {
  dashboards,
  linkTypes,
  organizationRoleAssignments,
  organizations,
  priorities,
  projects,
  sbuMemberships,
  sprints,
  users,
  workflowStatuses,
  workflows,
} from "../../src/db/schema";
import { takeBackup } from "../../src/infrastructure/backup/backup";
import { getFileStorage } from "../../src/infrastructure/files/file-storage";
import { jobKinds } from "../../src/infrastructure/jobs/job-kinds";
import { runJobs } from "../../src/infrastructure/jobs/run-jobs";
import { dispatchOutbox } from "../../src/infrastructure/outbox/dispatch-outbox";
import { hashPassword } from "../../src/modules/auth/password-hash";
import { addComment } from "../../src/modules/comments/comments";
import { addGadget, createDashboard, setDashboardShares } from "../../src/modules/dashboards/dashboards";
import { createField } from "../../src/modules/fields/fields";
import { setProjectTypeFields } from "../../src/modules/fields/project-fields";
import { uploadAttachment } from "../../src/modules/files/attachments";
import { createFileHandlers, fileEventDefinitions } from "../../src/modules/files/file-events";
import { saveFilter } from "../../src/modules/filters/saved-filters";
import { addGroupMember, createGroup } from "../../src/modules/groups/groups";
import { createAnnouncementHandlers } from "../../src/modules/notifications/announce";
import { ANNOUNCE_EVENTS, notificationEventDefinitions } from "../../src/modules/notifications/notification-events";
import { setItemWatch } from "../../src/modules/notifications/watching";
import { ensureOrganization } from "../../src/modules/organization/ensure-organization";
import type { Actor } from "../../src/modules/permissions/authorize";
import { PROJECT_COLORS } from "../../src/modules/permissions/project-permissions";
import { createProject, getProjectAccess, setProjectRole } from "../../src/modules/projects/projects";
import { createComponent, createVersion } from "../../src/modules/releases/releases";
import { createSbu } from "../../src/modules/sbus/sbus";
import { createSprint, startSprint } from "../../src/modules/sprints/sprints";
import { logWork } from "../../src/modules/time-tracking/work-logs";
import { addItemLink } from "../../src/modules/work-items/links";
import { createItem } from "../../src/modules/work-items/work-items";
import { completeSprint } from "../../src/workflows/complete-sprint";
import { moveCard } from "../../src/workflows/move-card";
import { planItems } from "../../src/workflows/plan-items";
import { actorFor } from "../helpers/accounts";
import { paragraphDoc } from "../helpers/items";
import { builtInTypeId } from "../helpers/projects";
import { PNG } from "../helpers/sample-files";
import { prepareTestDatabase, siblingTestDatabase } from "../helpers/test-database";
import { loadPaths, type LoadData, type LoadItem, type LoadProject } from "./load-data";
import {
  COMMON_WORD,
  FULL_SIZE,
  GROUPS_PER_SBU,
  SBU_COUNT,
  SEALED_MARKER,
  VOCABULARY,
  emailOf,
  maySeeProject,
  nameOf,
  pick,
  projectKey,
  projectLead,
  restrictedToken,
  sbuAdmin,
  sbuOfProject,
  sbusOf,
  seeded,
  sentence,
  sizes,
  spread,
  viewerSbuOf,
  type DataSize,
} from "./load-plan";

/**
 * Builds the load test's data through the app's commands, then backs it up (Phase 21 C3, D5):
 *
 *   npm run load:data                                the full set, 100,000 items
 *   npm run load:data -- --items 600 --people 40 --suffix smoke --no-backup
 *
 * Into `auralith_projects_load_test` (or `…_load_<suffix>_test`) beside the test database, with
 * files in `.local/load/<name>/files`. Never anywhere else. People and their SBU memberships are
 * written as rows, as the Knowledge Hub's builder does; everything else goes through the commands,
 * so history, search entries, audit rows and notices are what the app itself writes.
 */

const random = seeded(2121);
const SBU_NAMES = ["Atlas", "Beacon", "Cobalt", "Driftwood"];
const DAY = 24 * 60 * 60 * 1000;
const isoDay = (offsetDays = 0) => new Date(Date.now() + offsetDays * DAY).toISOString().slice(0, 10);

/** Runs `work` on every entry, at most `limit` at a time. */
async function inParallel<T>(entries: readonly T[], limit: number, work: (entry: T, index: number) => Promise<void>) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, entries.length) }, async () => {
      while (next < entries.length) {
        const index = next;
        next += 1;
        await work(entries[index], index);
      }
    }),
  );
}

function progress(label: string, started: number) {
  process.stdout.write(`${label} (${Math.round((performance.now() - started) / 1000)} s)\n`);
}

/** A seeded shuffle, so the same items are hidden in every build. */
function shuffled<T>(list: readonly T[]): T[] {
  const copy = [...list];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const other = Math.floor(random() * (index + 1));
    [copy[index], copy[other]] = [copy[other], copy[index]];
  }
  return copy;
}

type Built = LoadItem & { level: "epic" | "standard" | "subtask"; creator: number; statusId: string };

async function main() {
  const { values } = parseArgs({
    options: {
      items: { type: "string" },
      people: { type: "string" },
      suffix: { type: "string" },
      "no-backup": { type: "boolean" },
    },
  });
  const size: DataSize = {
    items: values.items ? Number(values.items) : FULL_SIZE.items,
    people: values.people ? Number(values.people) : FULL_SIZE.people,
  };
  if (!(size.items >= 400 && size.people >= 40)) throw new Error("Use at least 400 items and 40 people");
  if (values.suffix && !/^[a-z0-9]+$/.test(values.suffix)) throw new Error("The suffix is letters and digits");
  loadLocalEnv();
  const name = values.suffix ? `load_${values.suffix}` : "load";
  const urls = siblingTestDatabase(name);
  const paths = loadPaths(name);
  rmSync(paths.root, { recursive: true, force: true });
  mkdirSync(paths.files, { recursive: true });
  switchToLoadDatabase({ ...urls, fileDirectory: paths.files });
  const started = performance.now();
  await prepareTestDatabase(urls);
  const database = getDatabase();
  await ensureOrganization(database);
  const storage = getFileStorage();
  const shape = sizes(size);

  // Notices and file removals are delivered while the build goes on, as the worker would, so they
  // don't all wait for the end. Claims skip locked rows, so loops never deliver one twice.
  const definitions = { ...fileEventDefinitions, ...notificationEventDefinitions };
  const handlers = { ...createFileHandlers(storage), ...createAnnouncementHandlers(database, false) };
  const events = [...ANNOUNCE_EVENTS, ...Object.keys(createFileHandlers(storage))];
  let delivered = 0;
  let building = true;
  const deliver = async (whileBuilding: boolean) => {
    for (;;) {
      const count = await dispatchOutbox(database, definitions, handlers, { limit: 200, events });
      delivered += count;
      if (count > 0) continue;
      if (!whileBuilding || !building) return;
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
  };
  const background = Promise.all([deliver(true), deliver(true)]);

  // People: `size.people` who take part in runs, and the keeper, who alone may view sealed items.
  // The keeper belongs to every SBU and runs the organization's settings.
  const password = randomBytes(18).toString("base64url");
  const passwordHash = await hashPassword(password);
  const [{ id: organizationId }] = await database.select({ id: organizations.id }).from(organizations);
  const keeperIndex = size.people;
  const people = await database
    .insert(users)
    .values(
      Array.from({ length: size.people + 1 }, (_, person) => ({
        organizationId,
        email: emailOf(person),
        name: person === keeperIndex ? "Sealed Keeper" : nameOf(person),
        status: "active" as const,
        passwordHash,
      })),
    )
    .returning({ id: users.id, organizationId: users.organizationId, email: users.email });
  await database.insert(organizationRoleAssignments).values({ organizationId, userId: people[keeperIndex].id, role: "admin" });
  const actors: Actor[] = [];
  for (const person of people) actors.push(await actorFor(person));
  const keeper = actors[keeperIndex];
  progress(`${people.length} people`, started);

  // SBUs (by the command) with their members (as rows), and each SBU's groups by its admin.
  const sbuIds: string[] = [];
  for (let sbu = 0; sbu < SBU_COUNT; sbu += 1) sbuIds.push(await createSbu(database, keeper, SBU_NAMES[sbu]));
  const membersOf: number[][] = sbuIds.map(() => []);
  for (let person = 0; person < size.people; person += 1) {
    for (const sbu of sbusOf(person)) membersOf[sbu].push(person);
  }
  await database.insert(sbuMemberships).values(
    sbuIds.flatMap((sbuId, sbu) => [
      ...membersOf[sbu].map((person) => ({
        organizationId,
        sbuId,
        userId: people[person].id,
        role: person === sbuAdmin(sbu) ? ("admin" as const) : ("member" as const),
      })),
      { organizationId, sbuId, userId: people[keeperIndex].id, role: "member" as const },
    ]),
  );
  const groupsOf: { id: string; members: number[] }[][] = [];
  for (let sbu = 0; sbu < SBU_COUNT; sbu += 1) {
    groupsOf.push([]);
    for (let index = 0; index < GROUPS_PER_SBU; index += 1) {
      const id = await createGroup(database, actors[sbuAdmin(sbu)], { sbuId: sbuIds[sbu], name: `${SBU_NAMES[sbu]} circle ${index + 1}` });
      // Admins and leads are left out, so groups are made of people who only work in the projects.
      const pool = membersOf[sbu].filter((person) => person >= projectLead(shape.projects));
      const members = [...new Set(Array.from({ length: 5 }, () => pick(random, pool)))];
      for (const person of members) {
        await addGroupMember(database, actors[sbuAdmin(sbu)], { groupId: id, userId: people[person].id, emailEnabled: false });
      }
      groupsOf[sbu].push({ id, members });
    }
  }
  progress("SBUs and groups", started);

  // Two organization fields, used by each project's tasks (D5).
  const { fieldId: customerField } = await createField(database, keeper, { name: "Customer", type: "short-text", help: "" });
  const { fieldId: scoreField } = await createField(database, keeper, { name: "Effort score", type: "number", help: "" });
  const typeIds = {
    epic: await builtInTypeId("epic"),
    story: await builtInTypeId("story"),
    task: await builtInTypeId("task"),
    bug: await builtInTypeId("bug"),
    subtask: await builtInTypeId("subtask"),
  };
  const priorityIds = (await database.select({ id: priorities.id }).from(priorities).where(eq(priorities.organizationId, organizationId))).map((row) => row.id);
  const [linkType] = await database.select({ id: linkTypes.id }).from(linkTypes).where(eq(linkTypes.organizationId, organizationId)).limit(1);

  // Projects: created by their SBU's admin, led and administered by their lead, some shared with a
  // second SBU as Viewer (1.4).
  const loadProjects: LoadProject[] = [];
  for (let project = 0; project < shape.projects; project += 1) {
    const sbu = sbuOfProject(project);
    const admin = actors[sbuAdmin(sbu)];
    const key = projectKey(project);
    const created = await createProject(database, admin, {
      sbuId: sbuIds[sbu],
      key,
      name: `${SBU_NAMES[sbu]} ${project < shape.scrum ? "delivery" : "operations"} ${project + 1}`,
      description: sentence(random, 12),
      leadUserId: people[projectLead(project)].id,
      color: PROJECT_COLORS[project % PROJECT_COLORS.length],
      template: project < shape.scrum ? "scrum" : "kanban",
    });
    if (created.outcome !== "created") throw new Error(`Project key ${key} is taken`);
    const [row] = await database.select({ id: projects.id }).from(projects).where(eq(projects.key, key));
    const grant = async (principal: { type: "user" | "sbu"; id: string }, role: "administrator" | "viewer") =>
      setProjectRole(database, admin, {
        projectId: row.id,
        principal,
        role,
        expectedVersion: (await getProjectAccess(database, admin, row.id)).version,
      });
    await grant({ type: "user", id: people[projectLead(project)].id }, "administrator");
    const viewer = viewerSbuOf(project);
    if (viewer !== null) await grant({ type: "sbu", id: sbuIds[viewer] }, "viewer");
    const lead = actors[projectLead(project)];
    await setProjectTypeFields(database, lead, {
      projectId: row.id,
      itemTypeId: typeIds.task,
      shown: [],
      fields: [
        { fieldId: customerField, required: false },
        { fieldId: scoreField, required: false },
      ],
    });
    for (let index = 0; index < 3; index += 1) {
      await createVersion(database, lead, {
        projectId: row.id,
        details: { name: `${key} ${index + 1}.0`, description: sentence(random, 6), startDate: null, releaseDate: isoDay(30 * (index + 1)) },
      });
      await createComponent(database, lead, {
        projectId: row.id,
        details: { name: `${pick(random, VOCABULARY)} ${index + 1}`, description: sentence(random, 6), defaultAssigneeUserId: null },
      });
    }
    const statuses = await database
      .select({ id: workflowStatuses.id, name: workflowStatuses.name, category: workflowStatuses.category })
      .from(workflowStatuses)
      .innerJoin(workflows, eq(workflows.id, workflowStatuses.workflowId))
      .where(and(eq(workflows.projectId, row.id), isNull(workflowStatuses.removedAt)))
      .orderBy(asc(workflowStatuses.position));
    loadProjects.push({
      id: row.id,
      key,
      sbu,
      template: project < shape.scrum ? "scrum" : "kanban",
      lead: projectLead(project),
      statuses,
      sprintId: null,
      nextSprintId: null,
      boardItems: [],
    });
  }
  progress(`${loadProjects.length} projects`, started);

  // Items, through the create command, one project at a time per worker. Hidden ones are restricted
  // as they are created, so they are never visible to anyone else, even for a moment.
  // Each item's place in the list is reserved before it is created, as its token needs it.
  const items: Built[] = [];
  let reserved = 0;
  const groupPer = spread(shape.groupRestricted, shape.projects);
  const sealedPer = spread(shape.sealed, shape.projects);
  /** The project's SBU members who may comment and edit: everyone in the SBU but its admin. */
  const workersOf = (project: number) => membersOf[sbuOfProject(project)].filter((person) => person !== sbuAdmin(sbuOfProject(project)));
  await inParallel(loadProjects, 8, async (project, number) => {
    const workers = workersOf(number);
    const count = shape.itemsPerProject[number];
    const epics = Math.max(1, Math.round(count * shape.epicShare));
    const subtasks = Math.round(count * shape.subtaskShare);
    const standard = count - epics - subtasks;
    const order = shuffled(Array.from({ length: standard }, (_, index) => index));
    const groupSlots = new Set(order.slice(0, groupPer[number]));
    const sealedSlots = new Set(order.slice(groupPer[number], groupPer[number] + sealedPer[number]));
    const epicIds: string[] = [];
    const openStandard: Built[] = [];
    let madeHere = 0;
    const add = async (level: Built["level"], slot: number) => {
      madeHere += 1;
      const groupHidden = level === "standard" && groupSlots.has(slot);
      const sealed = level === "standard" && sealedSlots.has(slot);
      const group = groupHidden ? pick(random, groupsOf[project.sbu]) : undefined;
      const creator = sealed ? keeperIndex : group ? pick(random, group.members) : pick(random, workers);
      const index = reserved;
      reserved += 1;
      const kind = level === "epic" ? "epic" : level === "subtask" ? "subtask" : (["story", "story", "task", "task", "bug"] as const)[Math.floor(random() * 5)];
      const parent = level === "subtask" ? pick(random, openStandard) : undefined;
      const words = [sentence(random, 5).slice(0, -1)];
      if (random() < 0.1) words.push(COMMON_WORD);
      if (group) words.push(restrictedToken(index));
      if (sealed) words.push(SEALED_MARKER);
      const fields =
        kind === "task" ? { [customerField]: `${pick(random, VOCABULARY)} ${pick(random, VOCABULARY)}`, [scoreField]: String(1 + Math.floor(random() * 9)) } : undefined;
      const { itemId, key } = await createItem(database, actors[creator], {
        projectId: project.id,
        itemTypeId: typeIds[kind],
        summary: words.join(" "),
        description: random() < 0.4 || sealed || group ? paragraphDoc(`${sentence(random, 30)} ${words.slice(1).join(" ")}`.trim()) : null,
        priorityId: pick(random, priorityIds),
        assigneeUserId: sealed ? null : group ? people[creator].id : random() < 0.7 ? people[pick(random, workers)].id : null,
        labels: random() < 0.3 ? [pick(random, VOCABULARY.slice(0, 40))] : [],
        dueDate: random() < 0.2 ? isoDay(Math.floor(random() * 60) - 20) : null,
        parentId: parent ? parent.id : level === "standard" && epicIds.length > 0 && random() < 0.5 ? pick(random, epicIds) : null,
        restriction: sealed
          ? { userIds: [people[keeperIndex].id], groupIds: [] }
          : group
            ? { userIds: [people[creator].id], groupIds: [group.id] }
            : null,
        ...(project.template === "scrum" && kind !== "epic" && kind !== "subtask" && { estimate: pick(random, [1, 2, 3, 5, 8]) }),
        ...(fields && { fields }),
        requestKey: randomUUID(),
      });
      const built: Built = {
        id: itemId,
        key,
        project: number,
        hidden: sealed ? "sealed" : group ? { members: [...new Set([...group.members, creator])] } : null,
        level,
        creator,
        statusId: project.statuses[0].id,
      };
      items[index] = built;
      if (level === "epic") epicIds.push(itemId);
      if (level === "standard" && built.hidden === null) openStandard.push(built);
    };
    for (let slot = 0; slot < epics; slot += 1) await add("epic", slot);
    for (let slot = 0; slot < standard; slot += 1) {
      await add("standard", slot);
      // Subtasks spread through the build, under items already made.
      const room = madeHere < count - (standard - 1 - slot);
      if (room && slot % Math.max(1, Math.floor(standard / Math.max(1, subtasks))) === 0 && openStandard.length > 0) await add("subtask", slot);
    }
    while (madeHere < count) await add("subtask", 0);
    progress(`  ${project.key}: ${count} items`, started);
  });
  progress(`${items.length} items`, started);

  const indexOf = new Map(items.map((item, index) => [item.id, index]));
  const toLoadItem = (item: Built): LoadItem => ({ id: item.id, key: item.key, project: item.project, hidden: item.hidden });
  const move = async (actor: Actor, item: Built, statusId: string) => {
    await moveCard(database, actor, { itemId: item.id, shownStatusId: item.statusId, toStatusId: statusId, position: null, requestKey: randomUUID() });
    item.statusId = statusId;
  };
  const sprintVersion = async (sprintId: string) => (await database.select({ version: sprints.version }).from(sprints).where(eq(sprints.id, sprintId)))[0].version;
  const startNamed = async (lead: Actor, sprintId: string, name: string) =>
    startSprint(database, lead, {
      sprintId,
      expectedVersion: await sprintVersion(sprintId),
      details: { name, goal: sentence(random, 6), startDate: isoDay(), endDate: isoDay(14) },
      requestKey: randomUUID(),
    });
  const plan = async (actor: Actor, sprintId: string, list: Built[]) => {
    if (list.length > 0) await planItems(database, actor, { itemIds: list.map((item) => item.id), sprintId, position: null, requestKey: randomUUID() });
  };

  // Sprints and statuses (D5): Scrum projects have completed sprints (half of them), an active one
  // of 60 items across the board, and a planned next one. Kanban boards have work in every column.
  await inParallel(loadProjects, 8, async (project, number) => {
    const lead = actors[project.lead];
    const mine = items.filter((item) => item.project === number && item.level === "standard");
    const open = mine.filter((item) => item.hidden === null);
    const hidden = mine.filter((item) => item.hidden !== null);
    const done = project.statuses.find((status) => status.category === "done")!;
    let next = 0;
    const take = (count: number) => open.slice(next, (next += count));
    if (project.template === "scrum") {
      if (number < shape.withHistory) {
        for (let round = 1; round <= 3; round += 1) {
          const batch = take(20);
          const { sprintId } = await createSprint(database, lead, { projectId: project.id, name: `Sprint ${round}` });
          await plan(lead, sprintId, batch);
          await startNamed(lead, sprintId, `Sprint ${round}`);
          for (const item of batch.slice(0, 15)) await move(lead, item, done.id);
          await completeSprint(database, lead, { sprintId, expectedVersion: await sprintVersion(sprintId), destination: { kind: "backlog" }, requestKey: randomUUID() });
        }
      }
      const active = take(shape.sprintItems - 6);
      const { sprintId } = await createSprint(database, lead, { projectId: project.id, name: "Current sprint" });
      await plan(lead, sprintId, active);
      // Hidden items in the sprint, planned by someone who may view them: the board must leave them out.
      for (const item of hidden.slice(0, 6)) await plan(actors[item.creator], sprintId, [item]);
      await startNamed(lead, sprintId, "Current sprint");
      for (const [index, item] of active.entries()) {
        const status = project.statuses[index % (project.statuses.length - 1)];
        if (status.id !== item.statusId) await move(lead, item, status.id);
      }
      const { sprintId: nextSprintId } = await createSprint(database, lead, { projectId: project.id, name: "Next sprint" });
      await plan(lead, nextSprintId, take(20));
      project.sprintId = sprintId;
      project.nextSprintId = nextSprintId;
      project.boardItems = active.map((item) => ({ index: indexOf.get(item.id)!, statusId: item.statusId }));
    } else {
      for (const [index, item] of open.entries()) {
        const status = index % 3 === 0 ? done : project.statuses[index % project.statuses.length];
        if (status.id !== item.statusId) await move(lead, item, status.id);
      }
      project.boardItems = open
        .filter((item) => item.statusId !== done.id)
        .slice(0, 200)
        .map((item) => ({ index: indexOf.get(item.id)!, statusId: item.statusId }));
    }
    progress(`  ${project.key}: sprints and statuses`, started);
  });
  progress("Sprints and statuses", started);

  // Comments: on open items by the project's people, on group items by their members with the
  // item's token, on sealed items by the keeper with the marker (D9).
  const open = items.filter((item) => item.hidden === null);
  const grouped = items.filter((item) => item.hidden !== null && item.hidden !== "sealed");
  const sealed = items.filter((item) => item.hidden === "sealed");
  const body = (text: string) => paragraphDoc(text);
  await inParallel(Array.from({ length: shape.comments }, (_, index) => index), 8, async (index) => {
    const roll = index % 50;
    if (roll === 0 && sealed.length > 0) {
      const item = pick(random, sealed);
      await addComment(database, keeper, { itemId: item.id, replyToId: null, body: body(`${sentence(random, 10)} ${SEALED_MARKER}`), requestKey: randomUUID() });
    } else if (roll <= 3 && grouped.length > 0) {
      const item = pick(random, grouped);
      const members = (item.hidden as { members: number[] }).members;
      await addComment(database, actors[pick(random, members)], {
        itemId: item.id,
        replyToId: null,
        body: body(`${sentence(random, 10)} ${restrictedToken(indexOf.get(item.id)!)}`),
        requestKey: randomUUID(),
      });
    } else {
      const item = pick(random, open);
      await addComment(database, actors[pick(random, workersOf(item.project))], { itemId: item.id, replyToId: null, body: body(sentence(random, 14)), requestKey: randomUUID() });
    }
    if (index % 10_000 === 0 && index > 0) progress(`  ${index} comments`, started);
  });
  progress(`${shape.comments} comments`, started);

  // Work logs, links and attachments on open items, by the project's people.
  const openStandard = open.filter((item) => item.level === "standard");
  await inParallel(Array.from({ length: shape.workLogs }, (_, index) => index), 8, async () => {
    const item = pick(random, openStandard);
    await logWork(database, actors[pick(random, workersOf(item.project))], {
      itemId: item.id,
      workDate: isoDay(-Math.floor(random() * 30)),
      minutes: 15 * (1 + Math.floor(random() * 16)),
      note: sentence(random, 5),
      remaining: { kind: "leave" },
      requestKey: randomUUID(),
    });
  });
  progress(`${shape.workLogs} work logs`, started);
  let links = 0;
  await inParallel(Array.from({ length: shape.links }, (_, index) => index), 8, async () => {
    const item = pick(random, openStandard);
    const others = openStandard.filter((other) => other.project === item.project && other.id !== item.id);
    if (others.length === 0) return;
    const result = await addItemLink(database, actors[pick(random, workersOf(item.project))], {
      itemId: item.id,
      linkTypeId: linkType.id,
      otherItemId: pick(random, others).id,
      outward: true,
    });
    if (result.outcome === "linked") links += 1;
  });
  progress(`${links} links`, started);
  const attachments: LoadData["attachments"] = [];
  await inParallel(Array.from({ length: shape.attachments }, (_, index) => index), 4, async (index) => {
    const item = pick(random, openStandard);
    const picture = index % 4 === 0;
    const bytes = picture ? PNG : Buffer.from(`${sentence(random, 200)}\n`.repeat(1 + (index % 20)));
    const shown = await uploadAttachment(database, { storage, scanner: undefined }, actors[pick(random, workersOf(item.project))], {
      target: { itemId: item.id },
      name: `${picture ? "picture" : "notes"}-${index + 1}.${picture ? "png" : "txt"}`,
      unnamed: false,
      body: (async function* () {
        yield bytes;
      })(),
    });
    attachments.push({ id: shown.id, item: indexOf.get(item.id)! });
  });
  progress(`${attachments.length} attachments`, started);

  // Each person in the run watches up to five items they may view; some save filters and make
  // dashboards shared with a project they work in.
  await inParallel(Array.from({ length: size.people }, (_, person) => person), 8, async (person) => {
    const visible = openStandard.filter((item) => maySeeProject(person, item.project));
    for (let index = 0; index < 5 && visible.length > 0; index += 1) {
      await setItemWatch(database, actors[person], { itemId: pick(random, visible).id, watching: true });
    }
  });
  const loadDashboards: LoadData["dashboards"] = [];
  for (let person = 0; person < size.people; person += 1) {
    const mine = loadProjects.map((_, number) => number).filter((number) => maySeeProject(person, number));
    if (mine.length === 0) continue;
    const projectNumber = pick(random, mine);
    const project = loadProjects[projectNumber];
    if (person < shape.savedFilters) {
      await saveFilter(database, actors[person], { name: `${nameOf(person)}'s list`, query: `project = ${project.key} and text ~"${pick(random, VOCABULARY.slice(0, 60))}"`, columns: [] });
    }
    if (person < shape.dashboards) {
      const id = await createDashboard(database, actors[person], { name: `${project.key} overview`, description: "", layout: 2 });
      const version = async () => (await database.select({ version: dashboards.version }).from(dashboards).where(eq(dashboards.id, id)))[0].version;
      const source = { kind: "project" as const, projectId: project.id };
      await addGadget(database, actors[person], { dashboardId: id, type: "filter-results", settings: { source, columns: [], rows: 10 }, expectedVersion: await version() });
      await addGadget(database, actors[person], { dashboardId: id, type: "count-by-field", settings: { source, field: "status", chart: "bar" }, expectedVersion: await version() });
      await addGadget(database, actors[person], { dashboardId: id, type: "assigned-to-me", settings: {}, expectedVersion: await version() });
      await setDashboardShares(database, actors[person], { dashboardId: id, groupIds: [], sbuIds: [], projectIds: [project.id], expectedVersion: await version() });
      loadDashboards.push({ id, owner: person, project: projectNumber });
    }
  }
  progress("Watches, filters and dashboards", started);

  // The rest of the notices and any jobs, so a run starts with nothing waiting.
  building = false;
  await background;
  await Promise.all(Array.from({ length: 8 }, () => deliver(false)));
  while ((await runJobs(database, jobKinds, { kinds: Object.keys(jobKinds), limit: 20, maxMilliseconds: 60_000, maxBatches: 100 })) > 0) {
    // Until none are left.
  }
  progress(`${delivered} queued notices delivered`, started);

  const data: LoadData = {
    builtAt: new Date().toISOString(),
    size,
    password,
    keeperIndex,
    people: people.map((person) => ({ id: person.id, email: person.email! })),
    sbus: sbuIds.map((id, sbu) => ({ id, members: membersOf[sbu] })),
    projects: loadProjects,
    items: items.map(toLoadItem),
    attachments,
    dashboards: loadDashboards,
    priorityIds,
    taskTypeId: typeIds.task,
    words: VOCABULARY,
  };
  writeFileSync(paths.data, JSON.stringify(data));
  progress(`Data written to ${paths.data}`, started);

  if (!values["no-backup"]) {
    const manifest = await takeBackup(
      {
        ownerUrl: urls.ownerUrl,
        runtimeUrl: getEnv().DATABASE_URL,
        storage,
        tools: { pgDump: postgresTool("pg_dump"), pgRestore: postgresTool("pg_restore") },
      },
      path.resolve(paths.backup),
    );
    progress(`Backup of the database and ${manifest.files.length} files in ${paths.backup}`, started);
  }
  await closeDatabase();
}

main().catch(async (error: unknown) => {
  console.error(error instanceof Error ? (error.stack ?? error.message) : "Unknown error");
  await closeDatabase().catch(() => undefined);
  process.exit(1);
});
