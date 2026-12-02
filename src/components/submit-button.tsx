"use client";

import { useSyncExternalStore, type ReactNode } from "react";

import type { ButtonKind } from "./button-kinds";
import { Button } from "./fields";

const subscribe = () => () => {};

/**
 * Disabled until the page's script is ready. Before that a form would post natively, which browsers
 * send without an origin under this site's referrer policy, so the server refuses it.
 */
export function SubmitButton({
  pending,
  children,
  kind = "primary",
  label,
}: {
  pending: boolean;
  children: ReactNode;
  kind?: ButtonKind;
  /** An accessible name for a button that shows only an icon. */
  label?: string;
}) {
  const ready = useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );
  return (
    <Button disabled={!ready || pending} kind={kind} aria-label={label} title={label}>
      {children}
    </Button>
  );
}
