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
  disabled = false,
}: {
  pending: boolean;
  children: ReactNode;
  kind?: ButtonKind;
  /** An accessible name for a button that shows only an icon. */
  label?: string;
  /** Off until the form is ready to send, such as before anything is chosen. */
  disabled?: boolean;
}) {
  const ready = useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );
  return (
    <Button disabled={!ready || pending || disabled} kind={kind} aria-label={label} title={label}>
      {children}
    </Button>
  );
}
