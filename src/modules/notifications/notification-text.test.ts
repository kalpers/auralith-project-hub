import { describe, expect, it } from "vitest";

import { notificationText, type Described } from "./notification-text";

const bulk = (bulkCount: number, fields: string[] = []): Described => ({
  kind: "bulk_changed",
  actor: "Ana Ames",
  requester: null,
  key: null,
  summary: null,
  projectName: "Web",
  sprintName: null,
  commentId: null,
  fields,
  customNames: {},
  bulkCount,
});

describe("bulk edit notices (Phase 14 C5)", () => {
  it("counts the changed items the reader can view, without claiming they watch them all", () => {
    expect(notificationText(bulk(1))).toBe("Ana Ames changed 1 item in a bulk edit, including items you watch");
    expect(notificationText(bulk(37))).toBe("Ana Ames changed 37 items in a bulk edit, including items you watch");
  });

  it("says when some were assigned to the reader", () => {
    expect(notificationText(bulk(12, ["assigned"]))).toBe("Ana Ames changed 12 items in a bulk edit, assigning some to you");
  });
});
