import { describe, expect, it } from "vitest";

import { addressFrom } from "./client-address";

describe("addressFrom (Phase 20 D13)", () => {
  it("uses what Next.js recorded when no proxy is trusted", () => {
    expect(addressFrom("127.0.0.1", 0)).toBe("127.0.0.1");
    expect(addressFrom("::ffff:10.0.0.7", 0)).toBe("10.0.0.7");
  });

  it("takes the address the trusted proxy appended, not one the client sent", () => {
    // The client claimed 1.2.3.4; the proxy appended the address it really saw.
    expect(addressFrom("1.2.3.4, 203.0.113.9", 1)).toBe("203.0.113.9");
    expect(addressFrom("1.2.3.4, 203.0.113.9, 10.0.0.2", 2)).toBe("203.0.113.9");
  });

  it("normalizes ports, brackets and case", () => {
    expect(addressFrom("[2001:DB8::1]:443", 1)).toBe("2001:db8::1");
    expect(addressFrom("198.51.100.4:5000", 1)).toBe("198.51.100.4");
  });

  it("has no address when the header is missing or too short", () => {
    expect(addressFrom(null, 0)).toBeUndefined();
    expect(addressFrom("", 1)).toBeUndefined();
    expect(addressFrom("203.0.113.9", 2)).toBeUndefined();
  });
});
