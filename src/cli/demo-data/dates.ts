/** Plain calendar-date arithmetic for backdating demo history (`YYYY-MM-DD`, UTC days). */

export function addDays(date: string, days: number): string {
  const next = new Date(`${date}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + days);
  return next.toISOString().slice(0, 10);
}

export function daysBetween(from: string, to: string): number {
  const a = new Date(`${from}T00:00:00Z`).getTime();
  const b = new Date(`${to}T00:00:00Z`).getTime();
  return Math.round((b - a) / 86_400_000);
}

/** A timestamp partway between two dates (inclusive), chosen deterministically by `fraction` (0-1). */
export function timestampWithin(from: string, to: string, fraction: number): Date {
  const start = new Date(`${from}T09:00:00Z`).getTime();
  const end = new Date(`${to}T17:00:00Z`).getTime();
  const clamped = Math.min(1, Math.max(0, fraction));
  return new Date(start + (end - start) * clamped);
}
