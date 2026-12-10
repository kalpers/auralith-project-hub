/**
 * The Content Security Policy for screens (Phase 20 D17). No script runs without this request's
 * nonce; Next.js adds the nonce to its own scripts as it renders. Inline styles stay allowed for
 * React `style` attributes and can't run code. There are no embeds, so no frames are allowed.
 */
export function contentSecurityPolicy(input: { nonce: string; development: boolean }): string {
  // React in development rebuilds error stacks with eval, and hot reload uses a WebSocket. Never in a
  // production build.
  const devEval = input.development ? " 'unsafe-eval'" : "";
  const devSocket = input.development ? " ws://127.0.0.1:* ws://localhost:*" : "";
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${input.nonce}' 'strict-dynamic'${devEval}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "font-src 'self'",
    `connect-src 'self'${devSocket}`,
    "frame-src 'none'",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

/** On every response, set in next.config.ts (Phase 20 D18). They depend on nothing at run time. */
export const STATIC_SECURITY_HEADERS: { key: string; value: string }[] = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "no-referrer" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  { key: "Cross-Origin-Resource-Policy", value: "same-origin" },
];

/** Only over HTTPS, read at run time so one build serves both (Phase 20 D18). */
export const STRICT_TRANSPORT_SECURITY = "max-age=31536000";
