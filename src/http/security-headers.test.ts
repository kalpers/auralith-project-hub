import { describe, expect, it } from "vitest";

import { contentSecurityPolicy, STATIC_SECURITY_HEADERS } from "./security-headers";

describe("security headers (Phase 20 D17, D18)", () => {
  it("allows scripts only with the request's nonce, and no eval in production", () => {
    const policy = contentSecurityPolicy({ nonce: "abc123", development: false });
    expect(policy).toContain("script-src 'self' 'nonce-abc123' 'strict-dynamic'");
    expect(policy).not.toContain("unsafe-eval");
    expect(policy).not.toContain("ws:");
  });

  it("allows eval and the hot reload socket in development only", () => {
    const policy = contentSecurityPolicy({ nonce: "n", development: true });
    expect(policy).toContain("'unsafe-eval'");
    expect(policy).toContain("ws://127.0.0.1:*");
  });

  it("forbids frames, plug-ins, base changes and other form targets", () => {
    const policy = contentSecurityPolicy({ nonce: "n", development: false });
    for (const rule of [
      "default-src 'self'",
      "frame-src 'none'",
      "object-src 'none'",
      "base-uri 'none'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ]) {
      expect(policy).toContain(rule);
    }
  });

  it("sets the static headers", () => {
    const headers = Object.fromEntries(STATIC_SECURITY_HEADERS.map((header) => [header.key, header.value]));
    expect(headers["X-Content-Type-Options"]).toBe("nosniff");
    expect(headers["X-Frame-Options"]).toBe("DENY");
    expect(headers["Referrer-Policy"]).toBe("no-referrer");
    expect(headers["Permissions-Policy"]).toContain("camera=()");
    expect(headers["Cross-Origin-Opener-Policy"]).toBe("same-origin");
  });
});
