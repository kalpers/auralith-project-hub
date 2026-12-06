import { describe, expect, it } from "vitest";

import type { RichText } from "@/modules/work-items/content";

import { DEFAULT_EMAIL } from "./notification-kinds";
import {
  changedFields,
  chooseReasons,
  cut,
  dueDateToRemind,
  emailChoicesFor,
  fieldName,
  isDocument,
  isTimeZone,
  listNames,
  localDayAndHour,
  mentionCounts,
  mergeFields,
  MAX_FIELDS,
  newlyMentioned,
  nextDay,
  oneLine,
  timeZones,
  wantsEmail,
} from "./notification-rules";
import { notificationEmail, notificationText, type Described } from "./notification-text";

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const C = "00000000-0000-4000-8000-00000000000c";

const mention = (id: string) => ({ type: "mention", attrs: { id } });
const doc = (...ids: string[]): RichText =>
  ({
    type: "doc",
    content: [{ type: "paragraph", content: ids.map(mention) }],
  }) as unknown as RichText;

describe("mentions (D8)", () => {
  it("counts mentions anywhere in a document", () => {
    const nested = {
      type: "doc",
      content: [
        { type: "bulletList", content: [{ type: "listItem", content: [{ type: "paragraph", content: [mention(A)] }] }] },
        { type: "paragraph", content: [mention(A), mention(B)] },
      ],
    } as unknown as RichText;
    expect(mentionCounts(nested)).toEqual(new Map([[A, 2], [B, 1]]));
    expect(mentionCounts(null).size).toBe(0);
  });

  it("names only people mentioned more times than before", () => {
    expect(newlyMentioned(null, doc(A, B))).toEqual([A, B]);
    expect(newlyMentioned(doc(A), doc(A))).toEqual([]);
    // Moving text tells nobody; a second mention of the same person does.
    expect(newlyMentioned(doc(A, B), doc(B, A))).toEqual([]);
    expect(newlyMentioned(doc(A), doc(A, A))).toEqual([A]);
    expect(newlyMentioned(doc(A, B), doc(C))).toEqual([C]);
  });

  it("knows a document from other values", () => {
    expect(isDocument(doc(A))).toBe(true);
    expect(isDocument({ type: "doc" })).toBe(false);
    expect(isDocument("text")).toBe(false);
    expect(isDocument(null)).toBe(false);
  });
});

describe("changed fields (D10, C5)", () => {
  it("names each field once, custom fields by ID, and leaves out creation and workflow moves", () => {
    expect(
      changedFields([
        { field: "created", fromValue: null, toValue: null },
        { field: "status", fromValue: "x", toValue: "y" },
        { field: "resolution", fromValue: null, toValue: "r" },
        { field: "custom-field", fromValue: { fieldId: B, value: 1 }, toValue: { fieldId: B, value: 2 } },
        { field: "custom-field", fromValue: { fieldId: C, value: 1 }, toValue: null },
        { field: "status", fromValue: "y", toValue: "z" },
        { field: "status-moved", fromValue: "y", toValue: "z" },
      ]),
    ).toEqual(["status", "resolution", `custom-field:${B}`, `custom-field:${C}`]);
  });

  it("merges groups in order, each once, up to a limit", () => {
    expect(mergeFields(["priority", "labels"], ["labels", "status"])).toEqual(["priority", "labels", "status"]);
    const many = Array.from({ length: 30 }, (_, i) => `custom-field:${i}`);
    expect(mergeFields(many, ["status"])).toHaveLength(MAX_FIELDS);
  });

  it("names fields for people", () => {
    expect(fieldName("dueDate", {})).toBe("Due date");
    expect(fieldName(`custom-field:${B}`, { [B]: "Customer" })).toBe("Customer");
    expect(fieldName(`custom-field:${C}`, {})).toBe("A custom field");
    expect(fieldName("unknown", {})).toBe("A field");
    expect(listNames([])).toBe("");
    expect(listNames(["Priority"])).toBe("Priority");
    expect(listNames(["Priority", "Labels"])).toBe("Priority and Labels");
    expect(listNames(["Priority", "Labels", "Status"])).toBe("Priority, Labels and Status");
    expect(listNames(["Priority", "Labels", "Status", "Epic"])).toBe("Priority, Labels and 2 more");
  });
});

describe("reasons (D9)", () => {
  const watchers = [
    { userId: A, state: "watching" as const },
    { userId: B, state: "watching" as const },
    { userId: C, state: "muted" as const },
  ];

  it("gives each person the most specific reason, and never the actor", () => {
    const reasons = chooseReasons({ actorUserId: A, assigned: B, mentioned: [B, C], watchers, watcherKind: "changed" });
    expect(Object.fromEntries(reasons)).toEqual({ [B]: "assigned", [C]: "mentioned" });
  });

  it("leaves out muted watchers but still tells them of mentions (D3)", () => {
    expect(Object.fromEntries(chooseReasons({ actorUserId: null, watchers, watcherKind: "commented" }))).toEqual({
      [A]: "commented",
      [B]: "commented",
    });
    expect(Object.fromEntries(chooseReasons({ actorUserId: A, mentioned: [C], watchers, watcherKind: null }))).toEqual({
      [C]: "mentioned",
    });
  });
});

describe("email choices (D20)", () => {
  it("maps each kind to its choice, and a grouped change to status, fields or both", () => {
    expect(emailChoicesFor("changed", ["status"])).toEqual(["status"]);
    expect(emailChoicesFor("changed", ["priority"])).toEqual(["fields"]);
    expect(emailChoicesFor("changed", ["status", "priority"])).toEqual(["status", "fields"]);
    expect(emailChoicesFor("sprint_completed", [])).toEqual(["sprints"]);
    expect(emailChoicesFor("access_requested", [])).toEqual(["accessRequests"]);
    expect(emailChoicesFor("due_soon", [])).toEqual(["due"]);
  });

  it("emails by default all but field changes", () => {
    expect(wantsEmail(DEFAULT_EMAIL, "changed", ["priority"])).toBe(false);
    expect(wantsEmail(DEFAULT_EMAIL, "changed", ["priority", "status"])).toBe(true);
    expect(wantsEmail(DEFAULT_EMAIL, "mentioned", [])).toBe(true);
    expect(wantsEmail({ ...DEFAULT_EMAIL, mentioned: false }, "mentioned", [])).toBe(false);
  });
});

describe("due dates (C2, D12)", () => {
  it("knows time zones", () => {
    expect(isTimeZone("UTC")).toBe(true);
    expect(isTimeZone("Europe/Berlin")).toBe(true);
    expect(isTimeZone("Mars/Base")).toBe(false);
    expect(isTimeZone("")).toBe(false);
    expect(timeZones()[0]).toBe("UTC");
  });

  it("reads the day and hour in a zone", () => {
    const instant = new Date("2026-12-05T23:30:00Z");
    expect(localDayAndHour(instant, "UTC")).toEqual({ day: "2026-12-05", hour: 23 });
    expect(localDayAndHour(instant, "Pacific/Auckland")).toEqual({ day: "2026-12-06", hour: 12 });
    expect(localDayAndHour(instant, "America/New_York")).toEqual({ day: "2026-12-05", hour: 18 });
  });

  it("reminds about tomorrow from 08:00, and nothing before", () => {
    expect(dueDateToRemind(new Date("2026-12-05T07:59:00Z"), "UTC")).toBeNull();
    expect(dueDateToRemind(new Date("2026-12-05T08:00:00Z"), "UTC")).toBe("2026-12-06");
    // 07:30 in Berlin is 06:30 UTC; 09:00 in Berlin is 08:00 UTC.
    expect(dueDateToRemind(new Date("2026-12-05T06:30:00Z"), "Europe/Berlin")).toBeNull();
    expect(dueDateToRemind(new Date("2026-12-05T08:00:00Z"), "Europe/Berlin")).toBe("2026-12-06");
    // Across the date line: already the 6th in Auckland.
    expect(dueDateToRemind(new Date("2026-12-05T23:30:00Z"), "Pacific/Auckland")).toBe("2026-12-07");
    // Month and year ends.
    expect(nextDay("2026-12-31")).toBe("2027-01-01");
    expect(nextDay("2028-02-28")).toBe("2028-02-29");
  });
});

describe("text (D16, D21)", () => {
  it("keeps text on one line and cuts it on a character boundary", () => {
    expect(oneLine(" a\nb\t\u0007c ")).toBe("a b c");
    expect(cut("abcdef", 10)).toBe("abcdef");
    expect(cut("abcdef", 4)).toBe("abc…");
    expect(cut("😀😀😀😀", 3)).toBe("😀😀…");
  });

  const base: Described = {
    kind: "assigned",
    actor: "Ada\nLovelace",
    requester: null,
    key: "WEB-7",
    summary: "Fix\r\nthe login",
    projectName: "Web shop",
    sprintName: null,
    commentId: null,
    fields: [],
    customNames: {},
  };

  it("says what happened in one line, with names cleaned", () => {
    expect(notificationText(base)).toBe("Ada Lovelace assigned WEB-7 Fix the login to you");
    expect(notificationText({ ...base, kind: "mentioned", commentId: A })).toBe(
      "Ada Lovelace mentioned you in a comment on WEB-7 Fix the login",
    );
    expect(notificationText({ ...base, kind: "changed", fields: ["status", `custom-field:${B}`], customNames: { [B]: "Team" } })).toBe(
      "Ada Lovelace changed Status and Team on WEB-7 Fix the login",
    );
    expect(notificationText({ ...base, kind: "due_soon", actor: null })).toBe("WEB-7 Fix the login is due tomorrow");
    expect(notificationText({ ...base, kind: "sprint_started", key: null, summary: null, sprintName: "Sprint 4" })).toBe(
      "Ada Lovelace started Sprint 4 in Web shop",
    );
  });

  it("names a hidden item by its key only (C4)", () => {
    expect(notificationText({ ...base, kind: "access_requested", summary: null, requester: "Bo" })).toBe(
      "Bo asked for access to WEB-7 in Web shop",
    );
  });

  it("emails plain text with links and no content", () => {
    const email = notificationEmail(
      { ...base, kind: "commented", commentId: A },
      { open: "https://x.test/items/WEB-7#comment-a", choices: "https://x.test/account/notifications" },
    );
    expect(email.subject).toBe("Ada Lovelace commented on WEB-7 Fix the login");
    expect(email.subject).not.toMatch(/[\r\n]/);
    expect(email.text).toContain("https://x.test/items/WEB-7#comment-a");
    expect(email.text).toContain("https://x.test/account/notifications");
  });
});
