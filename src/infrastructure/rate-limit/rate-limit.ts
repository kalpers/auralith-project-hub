import { areRateLimitsOn } from "@/config/runtime";
import { AppError } from "@/infrastructure/errors/app-error";
import { logger } from "@/infrastructure/logging/logger";

const MINUTE = 60_000;

/**
 * Every limit (Phase 20 D13). "address" limits count by network address, the rest by person.
 * Generous for someone working normally; tight where a flood would send email or use CPU.
 */
export const LIMITS = {
  // By network address.
  "sign-in": { by: "address", limit: 30, windowMs: 15 * MINUTE },
  "account-links": { by: "address", limit: 10, windowMs: 15 * MINUTE },
  address: { by: "address", limit: 600, windowMs: MINUTE },
  // GitHub's webhooks, counted together under one key (Phase 23 D23).
  "code-host-webhook": { by: "address", limit: 600, windowMs: MINUTE },
  // By person.
  comment: { by: "person", limit: 30, windowMs: MINUTE },
  upload: { by: "person", limit: 60, windowMs: 60 * MINUTE },
  import: { by: "person", limit: 20, windowMs: 60 * MINUTE },
  export: { by: "person", limit: 30, windowMs: 60 * MINUTE },
  "bulk-edit": { by: "person", limit: 20, windowMs: 60 * MINUTE },
  search: { by: "person", limit: 60, windowMs: MINUTE },
  "live-connection": { by: "person", limit: 30, windowMs: MINUTE },
  request: { by: "person", limit: 300, windowMs: MINUTE },
} as const satisfies Record<string, { by: "address" | "person"; limit: number; windowMs: number }>;

export type LimitName = keyof typeof LIMITS;
export type PersonLimit = { [K in LimitName]: (typeof LIMITS)[K]["by"] extends "person" ? K : never }[LimitName];
export type AddressLimit = Exclude<LimitName, PersonLimit>;

/** A request over a limit. The response says when to try again, and nothing else. */
export class RateLimitedError extends AppError {
  constructor(readonly retryAfterSeconds: number) {
    super("rate_limited");
  }
}

type Window = { start: number; count: number; logged: boolean };

/**
 * Fixed windows kept in this process's memory (D10). Exactly one web process and one collaboration
 * process run, so each sees every request it serves. A restart forgets the counts, which only
 * ends windows early.
 */
export class RateLimiter {
  private readonly windows = new Map<string, Window>();
  private takes = 0;

  constructor(private readonly now: () => number = () => Date.now()) {}

  /** Counts one request. Returns 0 when allowed, or the seconds until the window ends. */
  take(name: LimitName, key: string): number {
    const rule = LIMITS[name];
    const at = this.now();
    if (++this.takes % 1000 === 0) this.forgetEnded(at);
    const id = `${name}\u0000${key}`;
    let window = this.windows.get(id);
    if (!window || at - window.start >= rule.windowMs) {
      window = { start: at, count: 0, logged: false };
      this.windows.set(id, window);
    }
    window.count += 1;
    if (window.count <= rule.limit) return 0;
    return Math.max(1, Math.ceil((window.start + rule.windowMs - at) / 1000));
  }

  /** Whether this window's refusal is the first, so a flood logs once per window. */
  firstRefusal(name: LimitName, key: string): boolean {
    const window = this.windows.get(`${name}\u0000${key}`);
    if (!window || window.logged) return false;
    window.logged = true;
    return true;
  }

  get size(): number {
    return this.windows.size;
  }

  private forgetEnded(at: number): void {
    const longest = Math.max(...Object.values(LIMITS).map((rule) => rule.windowMs));
    for (const [id, window] of this.windows) {
      if (at - window.start >= longest) this.windows.delete(id);
    }
  }
}

// Stored on globalThis so the proxy, route handlers, actions and dev-server reloads share one.
const store = globalThis as typeof globalThis & { auralithRateLimiter?: RateLimiter };

export function getRateLimiter(): RateLimiter {
  store.auralithRateLimiter ??= new RateLimiter();
  return store.auralithRateLimiter;
}

/**
 * Counts a request against a limit and throws RateLimitedError when over it. The first refusal in
 * a window is logged with the limit, person and address; refusals are never audited (D12).
 */
export function enforceLimit(
  name: LimitName,
  subject: { userId?: string; address?: string },
  limiter: RateLimiter = getRateLimiter(),
): void {
  if (!areRateLimitsOn()) return;
  const key = LIMITS[name].by === "address" ? subject.address : subject.userId;
  if (!key) return;
  const wait = limiter.take(name, key);
  if (wait === 0) return;
  if (limiter.firstRefusal(name, key)) {
    logger.warn("Rate limit reached", { limit: name, userId: subject.userId, address: subject.address });
  }
  throw new RateLimitedError(wait);
}
