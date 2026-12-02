"use client";

import Link from "next/link";
import { useActionState, useEffect, useRef } from "react";

import type { FormAction } from "@/http/action-state";

import { Field } from "./fields";
import { SubmitButton } from "./submit-button";

/** Sets a password with the token in the URL fragment, which is removed from the address bar. */
export function LinkPasswordForm({ action }: { action: FormAction }) {
  const token = useRef("");
  const [state, run, pending] = useActionState<Awaited<ReturnType<FormAction>>, FormData>(
    (previous, form) => {
      form.set("token", token.current);
      return action(previous, form);
    },
    { status: "idle" },
  );

  useEffect(() => {
    // Opening another link on this page changes only the fragment, so start again.
    const reload = () => window.location.reload();
    window.addEventListener("hashchange", reload);
    if (window.location.hash) {
      token.current = window.location.hash.slice(1);
      window.history.replaceState(null, "", window.location.pathname);
    }
    return () => window.removeEventListener("hashchange", reload);
  }, []);

  if (state.status === "done") {
    return (
      <p role="status" className="rounded-md border-l-4 border-success bg-success-soft px-3 py-2 text-sm">
        {state.message}{" "}
        <Link href="/sign-in" className="text-link font-medium">
          Sign in
        </Link>
      </p>
    );
  }
  return (
    <form autoComplete="off" action={run} className="flex flex-col items-stretch gap-4">
      <Field
        label="New password (at least 12 characters)"
        name="password"
        type="password"
        autoComplete="new-password"
      />
      <SubmitButton pending={pending}>Set password</SubmitButton>
      {state.status === "failed" && (
        <p role="alert" className="rounded-md border-l-4 border-danger bg-danger-soft px-3 py-2 text-sm">
          {state.message}
        </p>
      )}
    </form>
  );
}
