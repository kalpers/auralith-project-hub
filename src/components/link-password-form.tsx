"use client";

import Link from "next/link";
import { useActionState, useEffect, useRef } from "react";

import type { FormAction } from "@/http/action-state";

import { Button, Field } from "./fields";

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
      <p role="status">
        {state.message} <Link href="/sign-in">Sign in</Link>
      </p>
    );
  }
  return (
    <form action={run} className="flex flex-col items-start gap-3">
      <Field
        label="New password (at least 12 characters)"
        name="password"
        type="password"
        autoComplete="new-password"
      />
      <Button disabled={pending}>Set password</Button>
      {state.status === "failed" && <p role="alert">{state.message}</p>}
    </form>
  );
}
