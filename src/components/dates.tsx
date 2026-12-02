/** Dates as people read them (Phase 3, D11): "2 Dec 2026", in UTC as before. */

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** A day from an instant or a `YYYY-MM-DD` date, or "" for nothing. */
export function formatDay(value: Date | string | null | undefined): string {
  if (value === null || value === undefined || value === "") return "";
  const iso = typeof value === "string" ? value : value.toISOString();
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!match) return "";
  return `${Number(match[3])} ${MONTHS[Number(match[2]) - 1]} ${match[1]}`;
}

/** A day and time, labeled UTC. */
export function formatTime(value: Date | null | undefined): string {
  if (!value) return "";
  return `${formatDay(value)}, ${value.toISOString().slice(11, 16)} UTC`;
}

/** A day, or a day and time, with its machine-readable value. */
export function DateText({ value, time = false }: { value: Date | string | null | undefined; time?: boolean }) {
  if (value === null || value === undefined || value === "") return null;
  const dateTime = typeof value === "string" ? value : time ? value.toISOString() : value.toISOString().slice(0, 10);
  return (
    <time dateTime={dateTime} title={typeof value === "string" ? undefined : formatTime(value)}>
      {time && typeof value !== "string" ? formatTime(value) : formatDay(value)}
    </time>
  );
}
