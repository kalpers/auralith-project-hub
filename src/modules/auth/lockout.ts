export const MAX_FAILURES = 5;

/** 15 minutes, doubling with each lock, up to 24 hours. */
export function lockMinutes(lockCount: number): number {
  return Math.min(15 * 2 ** (lockCount - 1), 24 * 60);
}
