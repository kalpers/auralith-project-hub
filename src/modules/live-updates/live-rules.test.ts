import { describe, expect, it } from "vitest";

import type { ItemEvent } from "./live-events";
import { concerns, formatEvent, routeItemEvent, routeProjectEvent, routeUserEvent, type Topic } from "./live-rules";

const project = "00000000-0000-4000-8000-000000000001";
const other = "00000000-0000-4000-8000-000000000002";
const item = "00000000-0000-4000-8000-0000000000a1";
const subtask = "00000000-0000-4000-8000-0000000000a2";
const elsewhere = "00000000-0000-4000-8000-0000000000a3";

const list: Topic = { kind: "project", projectId: project };
const screen: Topic = { kind: "item", projectId: project, itemId: item };
const event = (over: Partial<ItemEvent> = {}): ItemEvent => ({
  projectId: project,
  itemId: item,
  parentId: null,
  change: "updated",
  ...over,
});

describe("which streams an event concerns", () => {
  it("is limited to the project", () => {
    expect(concerns(list, event({ projectId: other }))).toBe(false);
    expect(concerns(screen, event({ projectId: other }))).toBe(false);
  });

  it("reaches a list for every item, and a screen for its item and subtasks", () => {
    expect(concerns(list, event({ itemId: elsewhere }))).toBe(true);
    expect(concerns(screen, event())).toBe(true);
    expect(concerns(screen, event({ itemId: subtask, parentId: item }))).toBe(true);
    expect(concerns(screen, event({ itemId: elsewhere }))).toBe(false);
  });
});

describe("GitHub activity (Phase 23 D17, D20)", () => {
  it("reaches only the item's own screen, not lists or its parent's screen", () => {
    expect(concerns(screen, event({ change: "development" }))).toBe(true);
    expect(concerns(list, event({ change: "development" }))).toBe(false);
    expect(concerns(screen, event({ itemId: subtask, parentId: item, change: "development" }))).toBe(false);
  });

  it("is sent as a plain change to a reader who can view the item, and closes the screen of one who can't", () => {
    expect(routeItemEvent(screen, event({ change: "development" }), true)).toEqual({
      message: { type: "item.changed", itemId: item },
      close: false,
    });
    expect(routeItemEvent(screen, event({ change: "development" }), false)).toEqual({
      message: { type: "access.lost" },
      close: true,
    });
    expect(routeItemEvent(list, event({ change: "development" }), true)).toBeNull();
  });
});

describe("what a reader is sent (D18, D19)", () => {
  it("tells a reader who can view the item that it changed, by ID only", () => {
    expect(routeItemEvent(list, event(), true)).toEqual({
      message: { type: "item.changed", itemId: item },
      close: false,
    });
    expect(routeItemEvent(screen, event(), true)?.message).toEqual({
      type: "item.changed",
      itemId: item,
    });
  });

  it("tells a list reader who can't view it nothing, unless a restriction changed", () => {
    expect(routeItemEvent(list, event(), false)).toBeNull();
    expect(routeItemEvent(list, event({ change: "created" }), false)).toBeNull();
    expect(routeItemEvent(list, event({ change: "restricted" }), false)).toEqual({
      message: { type: "project.refresh" },
      close: false,
    });
  });

  it("closes an item screen that lost its item", () => {
    expect(routeItemEvent(screen, event({ change: "restricted" }), false)).toEqual({
      message: { type: "access.lost" },
      close: true,
    });
  });

  it("ignores a subtask the reader can't see", () => {
    expect(routeItemEvent(screen, event({ itemId: subtask, parentId: item }), false)).toBeNull();
  });

  it("never sends anything but IDs and a type", () => {
    for (const visible of [true, false]) {
      for (const change of ["created", "updated", "restricted"] as const) {
        const delivery = routeItemEvent(list, event({ change }), visible);
        if (delivery) {
          expect(Object.keys(delivery.message).sort()).toEqual(
            delivery.message.type === "item.changed" ? ["itemId", "type"] : ["type"],
          );
        }
      }
    }
  });

  it("frames a message as one data line", () => {
    expect(formatEvent({ type: "project.refresh" })).toBe('data: {"type":"project.refresh"}\n\n');
  });
});

describe("project events (Phase 6 D17)", () => {
  const workflow = { projectId: project, change: "workflow" as const };

  it("tells streams on the project to refresh, with no ID, if the reader can still view them", () => {
    expect(routeProjectEvent(list, workflow, true)).toEqual({
      message: { type: "project.refresh" },
      close: false,
    });
    expect(routeProjectEvent(screen, workflow, true)?.message).toEqual({ type: "project.refresh" });
  });

  it("sends nothing to other projects or readers who lost access", () => {
    expect(routeProjectEvent(list, { ...workflow, projectId: other }, true)).toBeNull();
    expect(routeProjectEvent(list, workflow, false)).toBeNull();
    expect(routeProjectEvent(screen, workflow, false)).toBeNull();
  });
});

describe("user events (Phase 16 D30)", () => {
  const me = "00000000-0000-4000-8000-0000000000a1";
  const someone = "00000000-0000-4000-8000-0000000000a2";
  const mine: Topic = { kind: "user", userId: me };
  const change = { userId: me, change: "dashboards" as const };

  it("tells only the person's own user streams to refresh, with no content", () => {
    expect(routeUserEvent(mine, me, change)).toEqual({ message: { type: "project.refresh" }, close: false });
  });

  it("sends nothing to someone else's streams or to project and item streams", () => {
    expect(routeUserEvent({ kind: "user", userId: someone }, someone, change)).toBeNull();
    expect(routeUserEvent(mine, someone, change)).toBeNull();
    expect(routeUserEvent({ kind: "project", projectId: someone }, me, change)).toBeNull();
    expect(routeProjectEvent(mine, { projectId: project, change: "workflow" }, true)).toBeNull();
    expect(concerns(mine, { projectId: project, itemId: item, parentId: null, change: "updated" })).toBe(false);
  });
});
