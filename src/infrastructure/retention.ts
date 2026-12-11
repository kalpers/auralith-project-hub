/**
 * How long plumbing rows are kept, in one place, so the clean-ups and the "Data kept" section of
 * the settings screen can't disagree (Phase 20 D22). None of these is a permanent record. Audit
 * rows, history and work logs are never removed (`README.md` 7.2).
 */
export const RETENTION = {
  /** Finished and cancelled background jobs (Phase 1 D18). */
  finishedJobDays: 30,
  /** Delivered email and notices in the outbox (Phase 1 D18). */
  deliveredEventDays: 30,
  /** Idempotency keys, from their first use (Phase 1 D15). */
  idempotencyHours: 24,
  /** Ended or expired sessions. */
  endedSessionDays: 30,
  /** GitHub webhook deliveries, from when they arrive (Phase 23 D13). */
  codeHostDeliveryDays: 30,
} as const;
