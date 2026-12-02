import { describe, expect, it } from "vitest";

import { formatDay, formatTime } from "./dates";

describe("dates", () => {
  it("show a day the way people read it, in UTC", () => {
    expect(formatDay(new Date("2026-11-29T23:30:00Z"))).toBe("29 Nov 2026");
    expect(formatDay(new Date("2026-01-01T00:00:00Z"))).toBe("1 Jan 2026");
  });

  it("read dates stored as YYYY-MM-DD", () => {
    expect(formatDay("2027-05-31")).toBe("31 May 2027");
  });

  it("show nothing for nothing or nonsense", () => {
    expect(formatDay(null)).toBe("");
    expect(formatDay(undefined)).toBe("");
    expect(formatDay("")).toBe("");
    expect(formatDay("soon")).toBe("");
    expect(formatTime(null)).toBe("");
  });

  it("label times as UTC", () => {
    expect(formatTime(new Date("2026-11-29T14:05:59Z"))).toBe("29 Nov 2026, 14:05 UTC");
  });
});
