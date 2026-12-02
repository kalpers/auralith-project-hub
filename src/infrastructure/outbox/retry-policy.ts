export const MAX_DELIVERY_ATTEMPTS = 8;
export const LEASE_SECONDS = 300;

/** 30 seconds, doubling after each failed attempt, up to an hour. */
export function retryDelaySeconds(attempts: number): number {
  return Math.min(30 * 2 ** (attempts - 1), 3600);
}
