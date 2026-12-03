import type { ItemEvent } from "./live-events";

/** What a stream listens to: a project's list, or one item's screen (D17). */
export type Topic =
  | { kind: "project"; projectId: string }
  | { kind: "item"; projectId: string; itemId: string };

/** What a browser is told. IDs and a change type only (`README.md` 3). */
export type LiveMessage =
  | { type: "item.changed"; itemId: string }
  | { type: "project.refresh" }
  | { type: "access.lost" };

export type Delivery = { message: LiveMessage; close: boolean } | null;

/** Whether an item event concerns a stream at all, before anyone's access is checked. */
export function concerns(topic: Topic, event: ItemEvent): boolean {
  if (topic.projectId !== event.projectId) return false;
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
  if (event.itemId === topic.itemId) return { message: { type: "access.lost" }, close: true };
  return null;
}

/** Streams one browser session may hold at once (D19). */
export const MAX_STREAMS_PER_SESSION = 10;
export const HEARTBEAT_MS = 25_000;
export const RECHECK_MS = 15_000;

/** One server-sent event. Data is one line of JSON, so it can't break the framing. */
export function formatEvent(message: LiveMessage): string {
  return `data: ${JSON.stringify(message)}\n\n`;
}
