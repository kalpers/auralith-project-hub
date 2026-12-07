import { randomUUID } from "node:crypto";

import { sql } from "drizzle-orm";
import postgres from "postgres";

import type { Database } from "@/db";
import { AppError } from "@/infrastructure/errors/app-error";
import { describeError, logger } from "@/infrastructure/logging/logger";
import { withTransaction } from "@/infrastructure/transactions/with-transaction";
import { requireUser, type Actor } from "@/modules/permissions/authorize";
import { itemAccess, requireItemPermission } from "@/modules/permissions/item-access";
import { projectAccess, requireProjectPermission } from "@/modules/permissions/project-access";

import {
  ACCESS_CHANNEL,
  ITEM_CHANNEL,
  itemEventSchema,
  projectEventSchema,
  userEventSchema,
  type ItemEvent,
  type ProjectEvent,
  type UserEvent,
} from "./live-events";
import {
  concerns,
  formatEvent,
  HEARTBEAT_MS,
  MAX_STREAMS_PER_SESSION,
  RECHECK_MS,
  routeItemEvent,
  routeProjectEvent,
  routeUserEvent,
  type LiveMessage,
  type Topic,
} from "./live-rules";

/** One open stream: who it is for, what it listens to, and how to reach it. */
export type LiveStream = {
  userId: string;
  sessionId: string;
  topic: Topic;
  /** Writes text to the browser. Throws if it has gone. */
  write: (text: string) => void;
  /** Ends the response. */
  end: () => void;
};

/**
 * Whether a reader may open a stream for a project's list or an item's screen (D17). Missing and
 * hidden give the same not found, as for the screens themselves.
 */
export async function openLiveTopic(
  database: Database,
  actor: Actor | null,
  request: { projectId: string } | { itemId: string } | { user: true },
): Promise<Topic> {
  return withTransaction(database, async (tx) => {
    // A person's own stream, for their dashboards (Phase 16 D30): an active account is enough.
    if ("user" in request) return { kind: "user", userId: (await requireUser(tx, actor)).id };
    if ("projectId" in request) {
      const { project } = await requireProjectPermission(
        tx,
        actor,
        { id: request.projectId },
        "project.browse",
      );
      return { kind: "project", projectId: project.id };
    }
    const { item } = await requireItemPermission(tx, actor, { id: request.itemId }, "project.browse");
    return { kind: "item", projectId: item.projectId, itemId: item.id };
  });
}

/**
 * The web process's open streams (`README.md` 3). One PostgreSQL connection listens for item and
 * access notices. Before an item event reaches a stream, its reader's access to that item is
 * checked again. An access notice, a reconnect of the listener, or every 15 seconds, every stream
 * is checked again and those that lost access are told and closed (12.8, D18).
 */
export class LiveHub {
  private readonly streams = new Map<string, LiveStream>();
  private listener: postgres.Sql | undefined;
  private starting: Promise<void> | undefined;
  private timers: NodeJS.Timeout[] = [];
  private recheckSoon: NodeJS.Timeout | undefined;
  private recheckRunning: Promise<void> | undefined;
  private recheckAgain = false;

  constructor(
    private readonly database: Database,
    private readonly databaseUrl: string,
  ) {}

  /** Starts listening once. Later calls wait for the first. */
  start(): Promise<void> {
    this.starting ??= (async () => {
      const listener = postgres(this.databaseUrl, { max: 1, onnotice: () => {} });
      this.listener = listener;
      // On a reconnect, notices may have been missed, so everything is checked again.
      const onListen = () => this.scheduleRecheck();
      await listener.listen(ITEM_CHANNEL, (payload) => void this.onItemEvent(payload), onListen);
      await listener.listen(ACCESS_CHANNEL, () => this.scheduleRecheck(), onListen);
      this.timers.push(
        setInterval(() => void this.recheckAll(), RECHECK_MS).unref(),
        setInterval(() => this.heartbeat(), HEARTBEAT_MS).unref(),
      );
    })();
    return this.starting;
  }

  /** Stops listening and ends every stream. For tests and shutdown. */
  async stop(): Promise<void> {
    for (const timer of this.timers) clearInterval(timer);
    this.timers = [];
    clearTimeout(this.recheckSoon);
    for (const id of [...this.streams.keys()]) this.close(id);
    await this.listener?.end({ timeout: 1 });
    this.listener = undefined;
    this.starting = undefined;
  }

  /** Whether a session may open another stream (D19). */
  hasRoom(sessionId: string): boolean {
    const open = [...this.streams.values()].filter((s) => s.sessionId === sessionId).length;
    return open < MAX_STREAMS_PER_SESSION;
  }

  /** Adds a stream, or refuses one over the limit for its session (D19). Returns its ID. */
  add(stream: LiveStream): string {
    if (!this.hasRoom(stream.sessionId)) throw new AppError("conflict");
    const id = randomUUID();
    this.streams.set(id, stream);
    return id;
  }

  remove(id: string): void {
    this.streams.delete(id);
  }

  get size(): number {
    return this.streams.size;
  }

  private close(id: string): void {
    const stream = this.streams.get(id);
    this.streams.delete(id);
    try {
      stream?.end();
    } catch {
      // Already gone.
    }
  }

  private deliver(id: string, message: LiveMessage, close: boolean): void {
    const stream = this.streams.get(id);
    if (!stream) return;
    try {
      stream.write(formatEvent(message));
    } catch {
      this.streams.delete(id);
      return;
    }
    if (close) this.close(id);
  }

  private heartbeat(): void {
    for (const [id, stream] of this.streams) {
      try {
        // A comment line, which browsers ignore; it keeps proxies from closing a quiet stream.
        stream.write(": ping\n\n");
      } catch {
        this.streams.delete(id);
      }
    }
  }

  /** Sends an item event to every stream it concerns whose reader can view the item now. */
  async onItemEvent(payload: string): Promise<void> {
    let event: ItemEvent;
    try {
      const parsed: unknown = JSON.parse(payload);
      const project = projectEventSchema.safeParse(parsed);
      if (project.success) return await this.onProjectEvent(project.data);
      const user = userEventSchema.safeParse(parsed);
      if (user.success) return this.onUserEvent(user.data);
      event = itemEventSchema.parse(parsed);
    } catch {
      return;
    }
    const targets = [...this.streams].filter(([, stream]) => concerns(stream.topic, event));
    if (targets.length === 0) return;
    let visible: Set<string>;
    try {
      const userIds = [...new Set(targets.map(([, stream]) => stream.userId))];
      const rows = await this.database.execute<{ id: string }>(sql`
        select u.id from users u
        where u.id in (${sql.join(
          userIds.map((id) => sql`${id}::uuid`),
          sql`, `,
        )})
          and exists (
            select 1 from ${itemAccess(sql`u.id`, { itemId: event.itemId })} a
            where a.permission = 'project.browse'
          )`);
      visible = new Set(rows.map((row) => row.id));
    } catch (error) {
      // Fails closed: nobody hears about it, and the next recheck settles who may stay.
      logger.error("Live event check failed", { error: describeError(error) });
      return;
    }
    for (const [id, stream] of targets) {
      const delivery = routeItemEvent(stream.topic, event, visible.has(stream.userId));
      if (delivery) this.deliver(id, delivery.message, delivery.close);
    }
  }

  /** Sends a person's own change to their own user streams only (Phase 16 D30). */
  onUserEvent(event: UserEvent): void {
    for (const [id, stream] of [...this.streams]) {
      const delivery = routeUserEvent(stream.topic, stream.userId, event);
      if (delivery) this.deliver(id, delivery.message, delivery.close);
    }
  }

  /**
   * Sends a project event to that project's streams whose readers can still view what they show: the
   * project for a list, the item for an item screen (Phase 6 D17).
   */
  async onProjectEvent(event: ProjectEvent): Promise<void> {
    const targets = [...this.streams].filter(
      ([, stream]) => stream.topic.kind !== "user" && stream.topic.projectId === event.projectId,
    );
    if (targets.length === 0) return;
    const allowed = new Set<string>();
    try {
      for (const [id, stream] of targets) {
        const { topic } = stream;
        if (topic.kind === "user") continue;
        const scope = topic.kind === "item" ? { itemId: topic.itemId } : { projectId: topic.projectId };
        const [row] = await this.database.execute<{ ok: boolean }>(sql`
          select exists (
            select 1 from ${itemOrProjectAccess(stream.userId, scope)} a
            where a.permission = 'project.browse'
          ) as ok`);
        if (row?.ok) allowed.add(id);
      }
    } catch (error) {
      logger.error("Live event check failed", { error: describeError(error) });
      return;
    }
    for (const [id, stream] of targets) {
      const delivery = routeProjectEvent(stream.topic, event, allowed.has(id));
      if (delivery) this.deliver(id, delivery.message, delivery.close);
    }
  }

  private scheduleRecheck(): void {
    clearTimeout(this.recheckSoon);
    this.recheckSoon = setTimeout(() => void this.recheckAll(), 100);
  }

  /** Checks every stream again. Runs one at a time; a request meanwhile runs once more after. */
  async recheckAll(): Promise<void> {
    if (this.recheckRunning) {
      this.recheckAgain = true;
      return this.recheckRunning;
    }
    this.recheckRunning = (async () => {
      do {
        this.recheckAgain = false;
        for (const [id, stream] of [...this.streams]) {
          if (!(await this.mayStay(stream))) this.deliver(id, { type: "access.lost" }, true);
        }
      } while (this.recheckAgain);
    })().finally(() => {
      this.recheckRunning = undefined;
    });
    return this.recheckRunning;
  }

  /** The same checks as opening it: a live session, an active account and access to the topic. */
  private async mayStay(stream: LiveStream): Promise<boolean> {
    const actor: Actor = {
      userId: stream.userId,
      sessionId: stream.sessionId,
      requestId: randomUUID(),
    };
    const { topic } = stream;
    try {
      await openLiveTopic(
        this.database,
        actor,
        topic.kind === "user"
          ? { user: true }
          : topic.kind === "project"
            ? { projectId: topic.projectId }
            : { itemId: topic.itemId },
      );
      return true;
    } catch (error) {
      if (!(error instanceof AppError)) {
        logger.error("Live access check failed", { error: describeError(error) });
      }
      return false;
    }
  }
}

/** Item access for an item screen, project access for a list. */
function itemOrProjectAccess(userId: string, scope: { itemId: string } | { projectId: string }) {
  if ("itemId" in scope) return itemAccess(userId, scope);
  return projectAccess(sql`${userId}::uuid`, scope.projectId);
}

// Stored on globalThis so dev-server reloads keep one hub and one listening connection.
const store = globalThis as typeof globalThis & { auralithProjectsLiveHub?: LiveHub };

export function getLiveHub(database: Database, databaseUrl: string): LiveHub {
  store.auralithProjectsLiveHub ??= new LiveHub(database, databaseUrl);
  return store.auralithProjectsLiveHub;
}
