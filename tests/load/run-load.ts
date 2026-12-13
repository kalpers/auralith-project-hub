import { execFile, spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs, promisify } from "node:util";

import { eq } from "drizzle-orm";
import postgres from "postgres";

import { assertLoopbackAppUrl, loadLocalEnv, loadProcessEnv, postgresTool, switchToLoadDatabase } from "../../src/config/tooling-env";
import { closeDatabase, getDatabase } from "../../src/db";
import { sprints, users } from "../../src/db/schema";
import { migrateDatabase } from "../../src/db/migrate";
import { restoreBackup } from "../../src/infrastructure/backup/backup";
import { DiskStorage } from "../../src/infrastructure/files/disk-storage";
import { removeSbuMember } from "../../src/modules/sbus/sbus";
import { actorFor } from "../helpers/accounts";
import { paragraphDoc } from "../helpers/items";
import { createEmptyTestDatabase, siblingTestDatabase } from "../helpers/test-database";
import { BrowserPerson } from "./browser-person";
import { HttpPerson, actionIds, type LiveMessage, type LiveStream } from "./http-person";
import { loadPaths, readLoadData, viewRule, type LoadData, type LoadItem, type LoadProject } from "./load-data";
import {
  COMMON_WORD,
  RESTRICTED_TOKEN,
  SEALED_MARKER,
  addressOf,
  maySeeProject,
  pick,
  removedWriters,
  roles,
  sbuAdmin,
  sbuOfProject,
  sbusOf,
  seeded,
  sentence,
} from "./load-plan";
import { ResourceSampler } from "./resources";
import { Recorder, StepError, codeOf, growth, weighted, type Phase, type Summary } from "./stats";

/**
 * The 100-person load run (Phase 21 D6 to D9):
 *
 *   npm run build
 *   npm run load                                       5 + 20 + 5 + 2 minutes
 *   npm run load -- --users 10 --minutes 1 --ramp 0.5 --stress 0 --settle 0.5 --data load_try --port 3210
 *
 * Restores the data's backup into a fresh database, starts the production build on it, plays the
 * people, then checks D8 and writes the results to `.local/load/results/<time>/`. Only on this
 * machine, only on a `…_load…_test` database.
 */

const MINUTE = 60_000;
const run$ = promisify(execFile);

/** D7: readers' steps, writers' steps, and what people in the browser do. */
const READER_MIX = { board: 25, item: 20, search: 20, backlog: 10, dashboard: 10, home: 10, notifications: 5 };
const WRITER_MIX = { move: 35, comment: 20, "log-work": 10, "edit-field": 15, create: 10, plan: 10 };
const BROWSER_MIX = { "b:board": 30, "b:comment": 30, "b:search": 20, "b:notifications": 20 };
const ACTIONS = [
  "moveCardAction",
  "getBoardCardAction",
  "addCommentAction",
  "logWorkAction",
  "saveItemFieldAction",
  "createBacklogItemAction",
  "planItemsAction",
  "completeSprintAction",
  "startSprintAction",
] as const;

const READ_KINDS = ["board", "item", "item-hidden", "search", "backlog", "dashboard", "home", "notifications", "live-refetch", "b:board", "b:search", "b:notifications"];
const WRITE_KINDS = ["sign-in", "move", "comment", "log-work", "edit-field", "create", "plan", "sprint-complete", "sprint-start", "b:comment"];

const random = seeded(2121);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const between = (low: number, high: number) => low + random() * (high - low);
const today = () => new Date().toISOString().slice(0, 10);

type Options = { users: number; minutes: number; ramp: number; stress: number; settle: number; data: string; port: number; out?: string; restore: boolean };

function options(): Options {
  const { values } = parseArgs({
    options: {
      users: { type: "string", default: "100" },
      minutes: { type: "string", default: "20" },
      ramp: { type: "string", default: "5" },
      stress: { type: "string", default: "100" },
      settle: { type: "string", default: "2" },
      data: { type: "string", default: "load" },
      port: { type: "string", default: "3200" },
      // The results folder's name, for the smoke test to find; a time stamp otherwise.
      out: { type: "string" },
      // Runs on the data as just built, without its backup: for the smoke test, once per build.
      "no-restore": { type: "boolean" },
    },
  });
  if (values.out !== undefined && !/^[a-z0-9-]+$/.test(values.out)) throw new Error("--out is letters, digits and dashes");
  return {
    users: Number(values.users),
    minutes: Number(values.minutes),
    ramp: Number(values.ramp),
    stress: Number(values.stress),
    settle: Number(values.settle),
    data: values.data!,
    port: Number(values.port),
    out: values.out,
    restore: !values["no-restore"],
  };
}

function startProcess(name: string, args: string[], env: NodeJS.ProcessEnv, logFolder: string): ChildProcess {
  const log = createWriteStream(path.join(logFolder, `${name}.log`));
  const child = spawn(process.execPath, args, { env, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout!.pipe(log);
  child.stderr!.pipe(log);
  return child;
}

/** Stops a process and anything it started, which `kill` alone doesn't on Windows. */
function stopProcess(child: ChildProcess): void {
  if (child.exitCode !== null || !child.pid) return;
  if (process.platform === "win32") spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  else child.kill();
}

async function waitFor(url: string, timeoutMs: number): Promise<void> {
  const started = performance.now();
  while (performance.now() - started < timeoutMs) {
    if (await fetch(url).then((response) => response.ok, () => false)) return;
    await sleep(500);
  }
  throw new Error(`${url} did not answer`);
}

type Removal = { person: number; commitAt?: number; endedMs?: number; accessLost?: boolean; nextWriteRefused?: boolean };

class Run {
  readonly recorder = new Recorder();
  readonly leaks: { kind: string; person: number; what?: string }[] = [];
  readonly removals = new Map<number, Removal>();
  readonly browsers = new Map<number, BrowserPerson>();
  readonly streams: LiveStream[] = [];
  /** Moves waiting for their live event: when each was sent (D8 live delay). */
  private readonly pendingMoves = new Map<string, number>();
  private readonly indexById: Map<string, number>;
  private readonly sealedKeys: RegExp | null;
  readonly sprintRuns: { project: string; completed: boolean; started: boolean }[] = [];
  stop = false;
  private readonly actions: Record<(typeof ACTIONS)[number], string>;

  constructor(
    readonly data: LoadData,
    readonly baseUrl: string,
  ) {
    this.rule = viewRule(data);
    this.indexById = new Map(data.items.map((item, index) => [item.id, index]));
    const sealed = data.items.filter((item) => item.hidden === "sealed").map((item) => item.key);
    this.sealedKeys = sealed.length > 0 ? new RegExp(`\\b(?:${sealed.join("|")})\\b`) : null;
    this.actions = actionIds(JSON.parse(readFileSync(".next/server/server-reference-manifest.json", "utf8")), ACTIONS) as Record<(typeof ACTIONS)[number], string>;
  }

  /** Whether a person may view an item for a request started at `at`, counting removals by then. */
  mayView(person: number, item: LoadItem, at: number): boolean {
    const removal = this.removals.get(person);
    if (removal?.commitAt !== undefined && removal.commitAt <= at) return false;
    return this.rule(person, item);
  }

  private readonly rule: (person: number, item: LoadItem) => boolean;

  /**
   * D9: the canary word, a sealed key, or a restricted item's token this person may not view. Gives
   * what matched with the text around it, kept in the results so a leak can be checked by hand.
   */
  leakIn(person: number, body: string, at: number): string | undefined {
    const around = (index: number, length: number) => body.slice(Math.max(0, index - 40), index + length + 40);
    const marker = body.indexOf(SEALED_MARKER);
    if (marker >= 0) return around(marker, SEALED_MARKER.length);
    const key = this.sealedKeys?.exec(body);
    if (key) return around(key.index, key[0].length);
    for (const match of body.matchAll(new RegExp(RESTRICTED_TOKEN.source, "g"))) {
      const item = this.data.items[Number(match[1])];
      if (item && !this.mayView(person, item, at)) return around(match.index, match[0].length);
    }
    return undefined;
  }

  leaked(person: number, body: string, at: number): boolean {
    const what = this.leakIn(person, body, at);
    if (what !== undefined) this.lastLeak.set(person, what);
    return what !== undefined;
  }

  /** What each person's last leak held, for the browser steps, which only throw. */
  private readonly lastLeak = new Map<number, string>();

  /**
   * `asked` is the item key in the address, which every item answer echoes in its route data, a
   * missing item's 404 as much as a hidden one's: it tells the person nothing they didn't send.
   */
  private check(kind: string, person: number, body: string, at: number, asked?: string): void {
    const text = asked ? body.replace(new RegExp(`\\b${asked}\\b`, "g"), "") : body;
    const what = this.leakIn(person, text, at);
    if (what !== undefined) {
      this.leaks.push({ kind, person, what });
      throw new StepError("leak");
    }
  }

  private projectsOf(person: number): number[] {
    return this.data.projects.map((_, number) => number).filter((number) => maySeeProject(person, number));
  }

  /**
   * The projects a person works in (their SBU's): the first two Scrum ones, which have a backlog to
   * plan, so writers share boards and live fan-out is measured.
   */
  private workProjects(person: number): number[] {
    const mine = this.data.projects
      .map((project, number) => ({ project, number }))
      .filter(({ project, number }) => sbusOf(person).includes(sbuOfProject(number)) && project.boardItems.length > 0)
      .sort((a, b) => Number(b.project.template === "scrum") - Number(a.project.template === "scrum"));
    return mine.map(({ number }) => number).slice(0, 2);
  }

  private word(): string {
    return random() < 0.2 ? COMMON_WORD : pick(random, this.data.words.slice(0, 120));
  }

  async signIn(person: number): Promise<HttpPerson> {
    const http = new HttpPerson(this.baseUrl, addressOf(person));
    await this.recorder.time("sign-in", () => http.signIn(this.data.people[person].email, this.data.password));
    return http;
  }

  /** A reader over HTTP, 5 to 20 s between steps (D7). About one item in 20 is one they may not view. */
  async reader(person: number): Promise<void> {
    const http = await this.signIn(person);
    const projects = this.projectsOf(person);
    const visible = this.data.items.filter((item) => this.mayView(person, item, 0));
    const hidden = this.data.items.filter((item) => item.hidden !== null && !this.mayView(person, item, 0));
    const dashboards = this.data.dashboards.filter((dashboard) => maySeeProject(person, dashboard.project));
    while (!this.stop) {
      const step = weighted(READER_MIX, random);
      const project = this.data.projects[pick(random, projects)];
      const kind = step === "item" && hidden.length > 0 && random() < 0.05 ? "item-hidden" : step;
      const started = performance.now();
      const asked = kind === "item" ? pick(random, visible).key : kind === "item-hidden" ? pick(random, hidden).key : undefined;
      await this.recorder
        .time(kind, async () => {
          const body = await (async () => {
            switch (kind) {
              case "board":
                return http.get(`/projects/${project.key}/board`);
              case "item":
                return http.get(`/items/${asked}`);
              case "item-hidden":
                // The same answer as a missing item (12.7).
                return http.get(`/items/${asked}`, 404);
              case "search":
                return http.get(`/search?q=${encodeURIComponent(random() < 0.5 ? `text ~ "${this.word()}"` : `project = ${project.key} and text ~ "${this.word()}"`)}`);
              case "backlog":
                return http.get(project.template === "scrum" ? `/projects/${project.key}/backlog` : `/projects/${project.key}/board`);
              case "dashboard":
                return dashboards.length > 0 ? http.get(`/dashboards/${pick(random, dashboards).id}`) : http.get("/dashboards");
              case "home":
                return http.get("/");
              case "notifications":
                return http.get("/notifications");
            }
          })();
          this.check(kind, person, body, started, asked);
        })
        .catch(() => undefined);
      await sleep(between(5_000, 20_000));
    }
  }

  /** A board's live event: checked for leaks, timed against the move that caused it, and refetched. */
  private onLive(person: number, http: HttpPerson, project: LoadProject, message: LiveMessage, at: number, removal: Removal | undefined): void {
    if (message.type === "access.lost") {
      if (removal) removal.accessLost = true;
      return;
    }
    if (message.type !== "item.changed") return;
    const index = this.indexById.get(message.itemId);
    // Items made in the run are open; only the builder's can be hidden.
    if (index !== undefined && !this.mayView(person, this.data.items[index], at - 1_000)) {
      // Item events carry IDs only: this is the event reaching someone who may not view the item.
      this.leaks.push({ kind: "live", person, what: `item.changed ${this.data.items[index].key}, ${Math.round(at - (this.removals.get(person)?.commitAt ?? at))} ms after removal` });
      return;
    }
    const sent = this.pendingMoves.get(message.itemId);
    if (sent !== undefined) this.recorder.add("live", at - sent);
    // The board reads the one card again, as the screen does (Phase 8 D23).
    const started = performance.now();
    void this.recorder
      .time("live-refetch", async () => {
        const result = await http.action(`/projects/${project.key}/board`, this.actions.getBoardCardAction, [{ projectKey: project.key, itemId: message.itemId, view: {} }]);
        this.check("live-refetch", person, result.text, started);
      })
      .catch(() => undefined);
  }

  /** A writer over HTTP with their board's live stream open, an action every 5 to 15 s (D7). */
  async writer(person: number): Promise<void> {
    const http = await this.signIn(person);
    const projectNumber = pick(random, this.workProjects(person));
    const project = this.data.projects[projectNumber];
    const removal = this.removals.get(person);
    let endedAt: number | undefined;
    const stream = await this.recorder.time("live-open", () =>
      http.listen(`/api/live?project=${project.id}`, (message, at) => this.onLive(person, http, project, message, at, removal)),
    );
    this.streams.push(stream);
    void stream.ended.then(() => (endedAt = performance.now()));
    const cards = project.boardItems;
    const backlog = this.data.items.filter((item, index) => item.project === projectNumber && item.hidden === null && !cards.some((card) => card.index === index));
    const pages = { board: `/projects/${project.key}/board`, backlog: `/projects/${project.key}/backlog` };

    while (!this.stop) {
      if (removal?.commitAt !== undefined) {
        // Removed from their SBU (D9): the stream must close and the next write be refused.
        const deadline = performance.now() + 30_000;
        while (endedAt === undefined && performance.now() < deadline) await sleep(20);
        removal.endedMs = endedAt === undefined ? undefined : endedAt - removal.commitAt;
        const card = pick(random, cards);
        const item = this.data.items[card.index];
        const result = await http
          .action(pages.board, this.actions.moveCardAction, [{ itemId: item.id, shownStatusId: card.statusId, toStatusId: project.statuses[0].id, position: null, requestKey: randomUUID() }])
          .catch((error: unknown) => ({ ok: !["401", "403", "404"].includes(codeOf(error)) }));
        removal.nextWriteRefused = !result.ok;
        stream.close();
        return;
      }
      const chosen = weighted(WRITER_MIX, random);
      // A Kanban board has no backlog to rank: those writers move a card instead.
      const step = chosen === "plan" && project.template !== "scrum" ? "move" : chosen;
      const card = pick(random, cards);
      const item = this.data.items[card.index];
      await this.recorder
        .time(step, async () => {
          switch (step) {
            case "move": {
              const others = project.statuses.filter((status) => status.id !== card.statusId);
              const to = pick(random, others);
              this.pendingMoves.set(item.id, performance.now());
              const result = await http.action(pages.board, this.actions.moveCardAction, [
                { itemId: item.id, shownStatusId: card.statusId, toStatusId: to.id, position: null, requestKey: randomUUID() },
              ]);
              if (!result.ok) throw new StepError("refused");
              const value = result.value as { outcome: string };
              // Another writer moved it first: the board would reload. A deliberate refusal.
              if (value.outcome === "moved") card.statusId = to.id;
              else this.recorder.add("move-stale", 0);
              setTimeout(() => this.pendingMoves.delete(item.id), 10_000);
              return;
            }
            case "comment":
              return this.call(http, `/items/${item.key}`, "addCommentAction", { itemId: item.id, replyToId: null, body: paragraphDoc(sentence(random, 12)), requestKey: randomUUID() });
            case "log-work":
              return this.call(http, `/items/${item.key}`, "logWorkAction", {
                itemId: item.id,
                workDate: today(),
                minutes: 15 * (1 + Math.floor(random() * 8)),
                note: sentence(random, 5),
                remaining: { kind: "leave" },
                requestKey: randomUUID(),
              });
            case "edit-field": {
              // The screen sends the value it showed; this one learns it from the first answer (2.9).
              const value = pick(random, this.data.priorityIds);
              const first = (await this.call(http, `/items/${item.key}`, "saveItemFieldAction", { itemId: item.id, field: "priority", shown: null, value })) as { outcome: string; current?: unknown };
              if (first.outcome === "conflict") {
                await this.call(http, `/items/${item.key}`, "saveItemFieldAction", { itemId: item.id, field: "priority", shown: first.current, value });
              }
              return;
            }
            case "create":
              return this.call(http, pages.backlog, "createBacklogItemAction", {
                projectId: project.id,
                itemTypeId: this.data.taskTypeId,
                priorityId: pick(random, this.data.priorityIds),
                summary: sentence(random, 6).slice(0, -1),
                sprintId: null,
                requestKey: randomUUID(),
              });
            case "plan": {
              // Ranks one backlog item above another, as dragging on the backlog does.
              if (backlog.length < 2) return;
              const first = pick(random, backlog);
              const other = pick(random, backlog);
              if (first.id === other.id) return;
              return this.call(http, pages.backlog, "planItemsAction", {
                itemIds: [first.id],
                sprintId: null,
                position: { beforeItemId: other.id },
                requestKey: randomUUID(),
              });
            }
          }
        })
        .catch(() => undefined);
      await sleep(between(5_000, 15_000));
    }
    stream.close();
  }

  /** Calls an action, failing the step on a refusal or an error answer. Gives its value. */
  private async call(http: HttpPerson, page: string, action: (typeof ACTIONS)[number], input: unknown): Promise<unknown> {
    const result = await http.action(page, this.actions[action], [input]);
    if (!result.ok) throw new StepError("refused");
    return result.value;
  }

  /** A sprint lead completes their active sprint and starts the next, once, then reads (D7). */
  async sprintLead(person: number, at: number): Promise<void> {
    const projectNumber = this.data.projects.findIndex((project) => project.lead === person && project.template === "scrum");
    if (projectNumber < 0) return this.reader(person);
    const project = this.data.projects[projectNumber];
    const http = await this.signIn(person);
    await sleep(at);
    const record = { project: project.key, completed: false, started: false };
    this.sprintRuns.push(record);
    const version = async (id: string) => (await getDatabase().select({ version: sprints.version }).from(sprints).where(eq(sprints.id, id)))[0].version;
    const page = `/projects/${project.key}/backlog`;
    await this.recorder
      .time("sprint-complete", async () => {
        const value = (await this.call(http, page, "completeSprintAction", {
          sprintId: project.sprintId,
          version: await version(project.sprintId!),
          destination: { kind: "sprint", sprintId: project.nextSprintId },
          requestKey: randomUUID(),
        })) as { outcome?: string };
        if (value.outcome === "refused") throw new StepError("refused");
        record.completed = true;
      })
      .catch(() => undefined);
    await sleep(between(5_000, 15_000));
    await this.recorder
      .time("sprint-start", async () => {
        const value = (await this.call(http, page, "startSprintAction", {
          sprintId: project.nextSprintId,
          version: await version(project.nextSprintId!),
          details: { name: "Load sprint", goal: "", startDate: today(), endDate: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10) },
          requestKey: randomUUID(),
        })) as { outcome?: string };
        if (value.outcome === "refused") throw new StepError("refused");
        record.started = true;
      })
      .catch(() => undefined);
    return this.reader(person);
  }

  /** A person on the screens with a board's live stream open, 10 to 30 s between steps (D7). */
  async browserPerson(person: number, browser: Awaited<ReturnType<typeof BrowserPerson.launch>>): Promise<void> {
    const email = this.data.people[person].email;
    const user = await this.recorder.time("b:sign-in", () =>
      BrowserPerson.open(browser, this.baseUrl, addressOf(person), email, this.data.password, (text) => this.leaked(person, text, performance.now())),
    );
    this.browsers.set(person, user);
    const project = this.data.projects[pick(random, this.workProjects(person))];
    const items = project.boardItems.map((card) => this.data.items[card.index]);
    while (!this.stop) {
      const step = weighted(BROWSER_MIX, random);
      await this.recorder
        .time(step, async () => {
          switch (step) {
            case "b:board":
              return user.board(project.key);
            case "b:comment":
              return user.comment(pick(random, items).key, sentence(random, 8));
            case "b:search":
              return user.search(`text ~ "${this.word()}"`);
            case "b:notifications":
              return user.notifications();
          }
        })
        .catch((error: unknown) => {
          if (codeOf(error) === "leak") this.leaks.push({ kind: step, person, what: this.lastLeak.get(person) });
        });
      // Back to the board, so its live stream stays open between steps.
      if (step !== "b:board") await user.board(project.key).catch(() => undefined);
      await sleep(between(10_000, 30_000));
    }
  }

  /** Exports, bulk edits and small CSV imports, one after another with pauses (D7). */
  async jobRunner(person: number, browser: Awaited<ReturnType<typeof BrowserPerson.launch>>, folder: string): Promise<void> {
    const http = await this.signIn(person);
    const user = await BrowserPerson.open(browser, this.baseUrl, addressOf(person), this.data.people[person].email, this.data.password, (text) =>
      this.leaked(person, text, performance.now()),
    );
    this.browsers.set(person, user);
    const projectNumber = pick(random, this.workProjects(person));
    const project = this.data.projects[projectNumber];
    const ids = project.boardItems.map((card) => this.data.items[card.index].id);
    let round = 0;
    while (!this.stop) {
      round += 1;
      const started = performance.now();
      await this.recorder
        .time("job:export", async () => {
          const body = await http.get(`/api/export?project=${project.key}&columns=key,summary,status`);
          this.check("job:export", person, body, started);
        })
        .catch(() => undefined);
      await sleep(between(20_000, 40_000));
      if (this.stop) break;
      const chosen = Array.from({ length: 20 }, () => pick(random, ids));
      await this.recorder.time("job:bulk-edit", () => user.bulkEdit([...new Set(chosen)], pick(random, ["High", "Low", "Medium"]))).catch(() => undefined);
      await sleep(between(20_000, 40_000));
      if (this.stop) break;
      const rows = Array.from({ length: 5 }, (_, index) => `Imported ${person} ${round} ${index + 1} ${sentence(random, 3).slice(0, -1)}`);
      await this.recorder.time("job:import", () => user.importCsv(project.key, path.join(folder, `import-${person}.csv`), rows)).catch(() => undefined);
      await sleep(between(20_000, 40_000));
    }
  }

  /** Removes a writer from their only SBU, by its admin, in this process (D9). */
  async remove(person: number): Promise<void> {
    const removal = this.removals.get(person)!;
    const sbu = sbusOf(person)[0];
    const [admin] = await getDatabase().select().from(users).where(eq(users.id, this.data.people[sbuAdmin(sbu)].id));
    await removeSbuMember(getDatabase(), await actorFor(admin), { sbuId: this.data.sbus[sbu].id, userId: this.data.people[person].id });
    removal.commitAt = performance.now();
  }
}

type Criterion = { what: string; target: string; measured: string; met: boolean };

function criteria(run: Run, steady: Summary[], memory: Record<string, number>, connections: { peak: number; max: number }): Criterion[] {
  const by = (kind: string) => steady.find((summary) => summary.kind === kind);
  const within = (kinds: string[], limit: number) => {
    const found = kinds.map(by).filter((summary): summary is Summary => summary !== undefined && summary.count > summary.failures);
    const worst = Math.max(...found.map((summary) => summary.p95));
    return { measured: `${found.map((summary) => `${summary.kind} ${summary.p95}`).join(", ")} ms`, met: found.length > 0 && worst <= limit };
  };
  const counted = steady.filter((summary) => !summary.kind.startsWith("job:"));
  const total = counted.reduce((sum, summary) => sum + summary.count, 0);
  const limited = counted.reduce((sum, summary) => sum + (summary.codes["429"] ?? 0), 0);
  const failures = counted.reduce((sum, summary) => sum + summary.failures, 0) - limited;
  const rate = total === 0 ? 0 : failures / total;
  const removals = [...run.removals.values()];
  const live = by("live");
  return [
    { what: "Screens and reads, 95th percentile", target: "≤ 1,000 ms", ...within(READ_KINDS, 1_000) },
    { what: "Writes, 95th percentile", target: "≤ 2,000 ms", ...within(WRITE_KINDS, 2_000) },
    { what: "Board live event delay, 95th percentile", target: "≤ 2,000 ms", measured: live ? `${live.p95} ms over ${live.count} events` : "none", met: (live?.p95 ?? Infinity) <= 2_000 },
    { what: "Errors, not counting 429s and deliberate refusals", target: "< 0.5%", measured: `${failures} of ${total} (${(rate * 100).toFixed(2)}%), ${limited} limited`, met: rate < 0.005 },
    { what: "Hidden content received", target: "0", measured: String(run.leaks.length), met: run.leaks.length === 0 },
    {
      what: "People removed mid-run: stream closed, next write refused",
      target: `all ${removals.length}`,
      measured: removals
        .map((removal) => `${removal.endedMs === undefined ? "open" : `${Math.round(removal.endedMs)} ms${removal.accessLost ? "" : " (no access.lost)"}`}, ${removal.nextWriteRefused ? "refused" : "ACCEPTED"}`)
        .join("; "),
      met: removals.length > 0 && removals.every((removal) => removal.endedMs !== undefined && removal.accessLost && removal.nextWriteRefused),
    },
    { what: "Database connections", target: `< ${connections.max}`, measured: `${connections.peak} at most`, met: connections.peak < connections.max },
    {
      what: "Memory growth over the steady period",
      target: "≤ 25%",
      measured: Object.entries(memory).map(([name, value]) => `${name} ${(value * 100).toFixed(1)}%`).join(", "),
      met: Object.values(memory).every((value) => value <= 0.25),
    },
  ];
}

function table(summaries: Summary[]): string {
  const rows = summaries.map(
    (s) => `| ${s.kind} | ${s.count} | ${s.failures}${Object.keys(s.codes).length ? ` (${Object.entries(s.codes).map(([code, n]) => `${code}: ${n}`).join(", ")})` : ""} | ${s.median} | ${s.p95} | ${s.p99} | ${s.max} |`,
  );
  return ["| Step | Count | Failed | Median ms | 95th ms | 99th ms | Max ms |", "|---|---|---|---|---|---|---|", ...rows].join("\n");
}

/**
 * Slow statements from PostgreSQL's log (D8): the text of each statement that took 200 ms or more,
 * which the app always sends with parameters, so it never holds content. Parameters aren't logged.
 */
async function slowStatements(container: string, since: string) {
  const { stdout, stderr } = await run$("docker", ["logs", "--since", since, container], { maxBuffer: 256 * 1024 * 1024 }).catch(() => ({ stdout: "", stderr: "" }));
  const found = new Map<string, { count: number; max: number; total: number }>();
  for (const line of `${stdout}\n${stderr}`.split("\n")) {
    const match = /duration: ([\d.]+) ms {2}(?:statement|execute [^:]*): (.*)$/.exec(line);
    if (!match) continue;
    const text = match[2].replace(/\s+/g, " ").slice(0, 200);
    const entry = found.get(text) ?? { count: 0, max: 0, total: 0 };
    const ms = Number(match[1]);
    found.set(text, { count: entry.count + 1, max: Math.max(entry.max, ms), total: entry.total + ms });
  }
  return [...found.entries()]
    .map(([text, entry]) => ({ text, count: entry.count, maxMs: Math.round(entry.max), meanMs: Math.round(entry.total / entry.count) }))
    .sort((a, b) => b.count * b.meanMs - a.count * a.meanMs)
    .slice(0, 15);
}

async function main() {
  const settings = options();
  loadLocalEnv();
  const baseUrl = `http://127.0.0.1:${settings.port}`;
  assertLoopbackAppUrl(baseUrl);
  const data = readLoadData(settings.data);
  if (settings.users + settings.stress > data.size.people) throw new Error(`The data has ${data.size.people} people`);
  const paths = loadPaths(settings.data);
  const urls = siblingTestDatabase(settings.data);
  const runFiles = settings.restore ? path.join(paths.root, "run-files") : paths.files;
  switchToLoadDatabase({ ...urls, fileDirectory: runFiles });
  if (!existsSync(".next/BUILD_ID")) throw new Error("Run npm run build first");
  if (await fetch(`${baseUrl}/api/health`).then(() => true, () => false)) throw new Error(`Something is on port ${settings.port}. Stop it first`);

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const results = path.join(paths.results, settings.out ?? stamp);
  rmSync(results, { recursive: true, force: true });
  mkdirSync(results, { recursive: true });
  const log = (line: string) => process.stdout.write(`[${new Date().toISOString().slice(11, 19)}] ${line}\n`);

  // A fresh copy of the data for every run (D6).
  if (settings.restore) {
    log("Restoring the data");
    await createEmptyTestDatabase(urls.ownerUrl);
    rmSync(runFiles, { recursive: true, force: true });
    mkdirSync(runFiles, { recursive: true });
    await restoreBackup(
      { ownerUrl: urls.ownerUrl, runtimeUrl: urls.runtimeUrl, storage: new DiskStorage(runFiles), tools: { pgDump: postgresTool("pg_dump"), pgRestore: postgresTool("pg_restore") } },
      path.resolve(paths.backup),
    );
  }
  // The data may predate later migrations: bring it up to date, as an upgrade would. A run on a
  // backup from before Phase 23 failed every item screen on its missing code host tables.
  log("Applying migrations");
  await migrateDatabase(urls.ownerUrl, urls.runtimeUrl);
  const owner =postgres(urls.ownerUrl, { max: 2, onnotice: () => {} });
  const databaseName = new URL(urls.runtimeUrl).pathname.slice(1);
  // Slow statements are logged for this database only, without their parameters (D8).
  const slowLog = await owner
    .unsafe(`alter database "${databaseName}" set log_min_duration_statement = 200; alter database "${databaseName}" set log_parameter_max_length = 0`)
    .then(() => true, () => false);
  const [{ max_connections: maxConnections }] = await owner<{ max_connections: string }[]>`show max_connections`;
  const logSince = new Date().toISOString();

  const env = loadProcessEnv({ ...urls, fileDirectory: runFiles }, baseUrl);
  const web = startProcess("web", ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", String(settings.port)], env, results);
  const sampler = new ResourceSampler({ web: web.pid!, driver: process.pid }, owner, databaseName, "auralith_projects-postgres-1");
  try {
    await waitFor(`${baseUrl}/api/health`, 120_000);
    log("The web process is up");
    const run = new Run(data, baseUrl);
    sampler.start();

    const split = roles(settings.users, settings.stress);
    for (const person of removedWriters(split.writers, data.projects.length)) run.removals.set(person, { person });
    const browser = await BrowserPerson.launch();
    const steadyMs = settings.minutes * MINUTE;
    const start = (person: number): Promise<void> => {
      if (split.browsers.includes(person)) return run.browserPerson(person, browser);
      if (split.jobRunners.includes(person)) return run.jobRunner(person, browser, results);
      if (split.writers.includes(person) || split.stressWriters.includes(person)) return run.writer(person);
      const lead = split.sprintLeads.indexOf(person);
      if (lead >= 0) return run.sprintLead(person, settings.ramp * MINUTE + ((lead + 1) * steadyMs) / (split.sprintLeads.length + 2));
      return run.reader(person);
    };
    const loops: Promise<void>[] = [];
    const launch = (person: number) =>
      loops.push(
        start(person).catch((error: unknown) => {
          run.recorder.add("person-failed", 0, false, codeOf(error));
          log(`Person ${person} stopped: ${codeOf(error)}`);
        }),
      );

    // Ramp: people sign in one by one (D6).
    const steadyPeople = [...split.admins, ...split.sprintLeads, ...split.browsers, ...split.jobRunners, ...split.writers, ...split.readers];
    const order = [...steadyPeople].sort(() => random() - 0.5);
    log(`Ramp: ${order.length} people over ${settings.ramp} minutes`);
    for (const person of order) {
      launch(person);
      await sleep((settings.ramp * MINUTE) / order.length);
    }

    run.recorder.phase = "steady";
    const steadyStart = performance.now();
    log(`Steady: ${settings.minutes} minutes`);
    const removeAt = Math.min(5 * MINUTE, steadyMs / 2);
    const removing = sleep(removeAt).then(async () => {
      log(`Removing ${run.removals.size} writers from their SBU`);
      for (const person of run.removals.keys()) await run.remove(person);
    });
    await sleep(steadyMs);
    await removing;
    const steadyEnd = performance.now();

    if (settings.stress > 0) {
      run.recorder.phase = "stress";
      const extra = [...split.stressWriters, ...split.stressReaders];
      log(`Step beyond: ${extra.length} more people for 5 minutes`);
      for (const person of extra) {
        launch(person);
        await sleep(MINUTE / extra.length);
      }
      await sleep(4 * MINUTE);
    }

    run.recorder.phase = "settle";
    run.stop = true;
    const settleStart = performance.now();
    log(`Settle: ${settings.settle} minutes with nobody working`);
    // Notices and jobs left when people stop, timed from then (D8 outbox lag, job queue).
    const waiting = async () =>
      (
        await owner<{ notices: number; jobs: number }[]>`
          select (select count(*)::int from outbox_events where status in ('pending', 'processing') and available_at <= now()) as notices,
                 (select count(*)::int from background_jobs where status in ('queued', 'running')) as jobs`
      )[0];
    const left = await waiting();
    let drainedMs: number | undefined;
    while (performance.now() - settleStart < 5 * MINUTE) {
      const now = await waiting();
      if (now.notices === 0 && now.jobs === 0) {
        drainedMs = performance.now() - settleStart;
        break;
      }
      await sleep(1_000);
    }
    await sleep(Math.max(0, settings.settle * MINUTE - (performance.now() - settleStart)));
    await Promise.race([Promise.all(loops), sleep(2 * MINUTE)]);
    sampler.stop();

    // Memory over the steady period (D8), from its first minute to its last.
    const memory: Record<string, number> = {};
    const series = sampler.samples
      .filter((sample) => sample.at >= steadyStart && sample.at <= steadyEnd && sample.processes.web)
      .map((sample): [number, number] => [sample.at, sample.processes.web.memoryMb]);
    memory.web = growth(series);
    const steadySamples = sampler.samples.filter((s) => s.at >= steadyStart && s.at <= steadyEnd);
    const allSamples = sampler.samples.filter((s) => s.at >= steadyStart);
    const connections = { peak: Math.max(0, ...allSamples.map((s) => s.database.active + s.database.idle)), max: Number(maxConnections) };
    const phases: Phase[] = ["ramp", "steady", "stress", "settle"];
    const summaries = Object.fromEntries(phases.map((phase) => [phase, run.recorder.summaries(phase)]));
    const checks = criteria(run, summaries.steady, memory, connections);
    const peak = (name: string, field: "cpu" | "memoryMb") => Math.max(0, ...steadySamples.filter((s) => s.processes[name]).map((s) => s.processes[name][field]));
    const resources = Object.fromEntries(["web", "driver"].map((name) => [name, { peakCpu: peak(name, "cpu"), peakMemoryMb: peak(name, "memoryMb") }]));
    const database = {
      peakActive: Math.max(0, ...steadySamples.map((s) => s.database.active)),
      peakWaitingOnLocks: Math.max(0, ...steadySamples.map((s) => s.database.waitingOnLocks)),
      peakPostgresCpu: Math.max(0, ...steadySamples.map((s) => s.postgresContainer?.cpu ?? 0)),
      peakPostgresMemoryMb: Math.max(0, ...steadySamples.map((s) => s.postgresContainer?.memoryMb ?? 0)),
      peakDriverLoopDelayMs: Math.max(0, ...steadySamples.map((s) => s.driverLoopDelayMs)),
    };
    const slow = slowLog ? await slowStatements("auralith_projects-postgres-1", logSince) : [];

    writeFileSync(
      path.join(results, "results.json"),
      JSON.stringify(
        {
          settings,
          data: { builtAt: data.builtAt, size: data.size },
          summaries,
          criteria: checks,
          removals: [...run.removals.values()],
          sprints: run.sprintRuns,
          backlog: { atSettle: left, drainedMs },
          resources,
          database,
          slowStatements: slow,
          leaks: run.leaks,
          samples: sampler.samples,
        },
        null,
        1,
      ),
    );
    const markdown = [
      `# Load run ${stamp}`,
      "",
      `${settings.users} people for ${settings.minutes} minutes after a ${settings.ramp}-minute ramp${settings.stress ? `, then ${settings.users + settings.stress} for 5 minutes` : ""}. Data built ${data.builtAt}: ${data.size.items} items, ${data.size.people} people.`,
      "",
      "## Criteria (D8)",
      "",
      "| Criterion | Target | Measured | Met |",
      "|---|---|---|---|",
      ...checks.map((c) => `| ${c.what} | ${c.target} | ${c.measured} | ${c.met ? "Yes" : "**No**"} |`),
      "",
      "## Steady period",
      "",
      table(summaries.steady),
      "",
      ...(settings.stress > 0 ? ["## Step beyond", "", table(summaries.stress), ""] : []),
      "## Background work and resources",
      "",
      `When people stopped, ${left.notices} outbox events and ${left.jobs} jobs were waiting; ${drainedMs === undefined ? "they had not all finished after 5 minutes" : `all were done after ${Math.round(drainedMs / 1000)} s`}. Sprint leads: ${run.sprintRuns.map((s) => `${s.project} ${s.completed ? "completed" : "NOT completed"}, ${s.started ? "started" : "NOT started"}`).join("; ") || "none"}.`,
      "",
      `Peak CPU (cores) and memory in the steady period: ${Object.entries(resources).map(([name, value]) => `${name} ${value.peakCpu} / ${value.peakMemoryMb} MB`).join("; ")}. PostgreSQL container peak ${database.peakPostgresCpu.toFixed(2)} cores, ${database.peakPostgresMemoryMb} MB. Database connections active at most ${database.peakActive}, waiting on locks at most ${database.peakWaitingOnLocks}. Driver event loop delay at most ${database.peakDriverLoopDelayMs} ms.`,
      "",
      "## Slow statements (200 ms or more)",
      "",
      slowLog ? (slow.length > 0 ? ["| Count | Mean ms | Max ms | Statement |", "|---|---|---|---|", ...slow.map((s) => `| ${s.count} | ${s.meanMs} | ${s.maxMs} | \`${s.text.replace(/\|/g, "\\|")}\` |`)].join("\n") : "None.") : "Not available: the database role may not set log_min_duration_statement.",
      "",
    ].join("\n");
    writeFileSync(path.join(results, "summary.md"), markdown);
    log(`Results in ${results}`);
    process.stdout.write(`\n${markdown}\n`);
    for (const stream of run.streams) stream.close();
    for (const person of run.browsers.values()) await person.close().catch(() => undefined);
    await browser.close();
    process.exitCode = checks.every((check) => check.met) ? 0 : 1;
  } finally {
    sampler.stop();
    stopProcess(web);
    await owner.end();
    await closeDatabase();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? (error.stack ?? error.message) : "Unknown error");
  process.exit(1);
});
