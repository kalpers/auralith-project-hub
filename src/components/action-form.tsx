"use client";

import { useActionState, type ReactNode } from "react";

import type { FormAction } from "@/http/action-state";

import { kindFor, type ButtonKind } from "./button-kinds";
import { SubmitButton } from "./submit-button";

/** A form that runs a server action and shows its result. */
export function ActionForm({
  action,
  submit,
  children,
  hideWhenDone = false,
  kind,
}: {
  action: FormAction;
  /** The button's text, and its accessible name. */
  submit: string;
  children?: ReactNode;
  hideWhenDone?: boolean;
  /** The button's look, if its words don't say (D10). */
  kind?: ButtonKind;
}) {
  const [state, run, pending] = useActionState(action, { status: "idle" });
  const done = state.status === "done";

  return (
    <div className="my-4">
      {!(done && hideWhenDone) && (
        <form autoComplete="off" action={run} className="flex flex-col items-start gap-3">
          {children}
          <SubmitButton pending={pending} kind={kind ?? kindFor(submit)}>
            {submit}
          </SubmitButton>
        </form>
      )}
      <div aria-live="polite" className="mt-2 text-sm">
        {state.status === "failed" && (
          <p
            role="alert"
            className="rounded-md border-l-4 border-danger bg-danger-soft px-3 py-2 text-fg"
          >
            {state.message}
          </p>
        )}
        {done && (
          <p
            role="status"
            className="rounded-md border-l-4 border-success bg-success-soft px-3 py-2 text-fg"
          >
            {state.message}
          </p>
        )}
        {done && state.link && (
          <p className="mt-3">
            Copy this link now. It won&apos;t be shown again.
            <input
              aria-label="Link"
              readOnly
              value={state.link}
              className="mt-1 block w-full rounded-md border border-control p-2 font-mono text-sm"
            />
          </p>
        )}
        {done && state.codes && (
          <div className="mt-3">
            <p>
              Keep these recovery codes somewhere safe. Each works once. They won&apos;t be shown
              again.
            </p>
            <ul
              aria-label="Recovery codes"
              className="mt-2 grid grid-cols-2 gap-x-6 gap-y-1 font-mono sm:max-w-xs"
            >
              {state.codes.map((code) => (
                <li key={code}>{code}</li>
              ))}
            </ul>
          </div>
        )}
        {done && state.setup && (
          <div className="mt-3">
            {/* The code is black on white in both modes, so authenticator apps can read it. */}
            <div className="inline-block rounded-md bg-white p-2">
              {/* eslint-disable-next-line @next/next/no-img-element -- made on the server, never fetched */}
              <img
                src={state.setup.image}
                alt="Setup code for your authenticator app"
                width={200}
                height={200}
              />
            </div>
            <p className="mt-2">
              Or enter this key:{" "}
              <code data-testid="setup-key" className="break-all">
                {state.setup.secret}
              </code>
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
