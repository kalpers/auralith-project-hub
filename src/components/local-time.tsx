"use client";

import { useEffect, useState } from "react";

import { formatTime } from "./dates";

/**
 * An instant in the reader's own time zone (Phase 10 D7): the server's page shows it in UTC, and
 * the browser rewrites it in local time once it runs, so the two never disagree while hydrating.
 */
export function LocalTime({ value }: { value: string }) {
  const [local, setLocal] = useState<string | null>(null);
  useEffect(() => {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return;
    // Set once the browser runs, after the server's UTC text has been matched.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLocal(
      new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(date),
    );
  }, [value]);
  const date = new Date(value);
  return (
    <time dateTime={value} title={Number.isNaN(date.getTime()) ? undefined : formatTime(date)}>
      {local ?? (Number.isNaN(date.getTime()) ? value : formatTime(date))}
    </time>
  );
}

/** `YYYY-MM-DDTHH:MM` in the reader's time zone, for a `datetime-local` input. */
export function toLocalInput(value: string | null): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** A `datetime-local` input's value as an instant, with the browser's own offset, or null. */
export function fromLocalInput(input: string): string | null {
  if (!input) return null;
  const date = new Date(input);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}
