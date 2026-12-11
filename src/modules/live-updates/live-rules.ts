import type { ItemEvent, ProjectEvent, UserEvent } from "./live-events";

/**
 * What a stream listens to: a project's list, one item's screen (D17), or a person's own
 * dashboards (Phase 16 D30).
 */
export type Topic =
  | { kind: "project"; projectId: string }
  | { kind: "item"; projectId: string; itemId: string }
  | { kind: "user"; userId: string; projectId?: undefined };

/** What a browser is told. IDs and a change type only (`README.md` 3). */
export type LiveMessage =
  | { type: "item.changed"; itemId: string }
  | { type: "project.refresh" }
  | { type: "access.lost" };

export type Delivery = { message: LiveMessage; close: boolean } | null;

/** Whether an item event concerns a stream at all, before anyone's access is checked. */
export function concerns(topic: Topic, event: ItemEvent): boolean {
  if (topic.kind === "user" || topic.projectId !== event.projectId) return false;
  // GitHub activity shows only on the item's own screen (Phase 23 D17, D20).
  if (event.change === "development") return topic.kind === "item" && event.itemId === topic.itemId;
  return topic.kind === "project" || event.itemId === topic.itemId || event.parentId === topic.itemId;
}

/**
 * What a stream gets for an item event, given whether its reader can view the item now (D18, D19):
 *
 * - A reader who can view it is told it changed.
 * - A list reader who can't is told only to refresh, with no ID, when a restriction changed, so an
 *   item they were shown disappears. Other changes to items they can't see aren't mentioned.
 * - On an item's screen, losing the item closes the stream. A subtask they can't see is ignored.
 */
export function routeItemEvent(topic: Topic, event: ItemEvent, canView: boolean): Delivery {
  if (!concerns(topic, event)) return null;
  if (canView) return { message: { type: "item.changed", itemId: event.itemId }, close: false };
  if (topic.kind === "project") {
    return event.change === "restricted" ? { message: { type: "project.refresh" }, close: false } : null;
  }
  if (topic.kind === "item" && event.itemId === topic.itemId) return { message: { type: "access.lost" }, close: true };
  return null;
}

/**
 * What a stream gets for a project event (Phase 6 D17): a content-free refresh, only for streams on
 * that project whose reader can still view what the stream shows. Others are left to the recheck.
 */
export function routeProjectEvent(topic: Topic, event: ProjectEvent, canView: boolean): Delivery {
  if (topic.kind === "user" || topic.projectId !== event.projectId || !canView) return null;
  return { message: { type: "project.refresh" }, close: false };
}

/** A person's own change reaches only their own user streams, as a content-free refresh (D30). */
export function routeUserEvent(topic: Topic, streamUserId: string, event: UserEvent): Delivery {
  if (topic.kind !== "user" || topic.userId !== event.userId || streamUserId !== event.userId) return null;
  return { message: { type: "project.refresh" }, close: false };
}

/** Streams one browser session may hold at once (D19). */
export const MAX_STREAMS_PER_SESSION = 10;
export const HEARTBEAT_MS = 25_000;
export const RECHECK_MS = 15_000;

/** One server-sent event. Data is one line of JSON, so it can't break the framing. */
export function formatEvent(message: LiveMessage): string {
  return `data: ${JSON.stringify(message)}\n\n`;
}
