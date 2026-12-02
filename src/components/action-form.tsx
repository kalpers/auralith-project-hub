"use client";

import { useActionState, type ReactNode } from "react";

import type { FormAction } from "@/http/action-state";

import { Button } from "./fields";

/** A form that runs a server action and shows its result. */
export function ActionForm({
  action,
  submit,
  children,
  hideWhenDone = false,
}: {
  action: FormAction;
  submit: string;
  children?: ReactNode;
  hideWhenDone?: boolean;
}) {
  const [state, run, pending] = useActionState(action, { status: "idle" });
  const done = state.status === "done";

  return (
    <div className="my-3">
      {!(done && hideWhenDone) && (
        <form action={run} className="flex flex-col items-start gap-3">
          {children}
          <Button disabled={pending}>{submit}</Button>
        </form>
      )}
      <div aria-live="polite" className="mt-2">
        {state.status === "failed" && <p role="alert">{state.message}</p>}
        {done && <p role="status">{state.message}</p>}
        {done && state.link && (
          <p>
            Copy this link now. It won&apos;t be shown again.
            <input
              aria-label="Link"
              readOnly
              value={state.link}
              className="mt-1 block w-full border p-2 font-mono text-sm"
            />
          </p>
        )}
        {done && state.codes && (
          <>
            <p>Keep these recovery codes somewhere safe. Each works once. They won&apos;t be shown again.</p>
            <ul aria-label="Recovery codes" className="font-mono">
              {state.codes.map((code) => (
                <li key={code}>{code}</li>
              ))}
            </ul>
          </>
        )}
        {done && state.setup && (
          <>
            {/* eslint-disable-next-line @next/next/no-img-element -- made on the server, never fetched */}
            <img src={state.setup.image} alt="Setup code for your authenticator app" width={200} height={200} />
            <p>
              Or enter this key: <code data-testid="setup-key">{state.setup.secret}</code>
            </p>
          </>
        )}
      </div>
    </div>
  );
}
