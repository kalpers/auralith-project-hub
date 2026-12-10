"use client";

import { signIn } from "next-auth/react";
import { useState, type FormEvent } from "react";

import { Field } from "./fields";
import { SubmitButton } from "./submit-button";

/** Asks for a two-step code only once the password is right. */
export function SignInForm({ returnTo }: { returnTo: string }) {
  const [codeNeeded, setCodeNeeded] = useState(false);
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setPending(true);
    setMessage("");
    const result = await signIn("credentials", {
      redirect: false,
      email: form.get("email"),
      password: form.get("password"),
      code: form.get("code") ?? "",
    }).catch(() => undefined);

    if (result?.ok && !result.error) {
      window.location.assign(returnTo);
      return;
    }
    setPending(false);
    if (result?.error === "code_needed") {
      setCodeNeeded(true);
      return;
    }
    setMessage(
      result?.error === "CredentialsSignin"
        ? "Sign-in failed. Check your details. After several failures, wait before trying again."
        : result?.error === "rate_limited"
          ? "Too many sign-in attempts from this network. Try again in 15 minutes."
          : "Something went wrong.",
    );
  }

  return (
    <form method="post" onSubmit={submit} className="flex flex-col items-stretch gap-4">
      <Field label="Email" name="email" type="email" autoComplete="username" readOnly={codeNeeded} />
      <Field
        label="Password"
        name="password"
        type="password"
        autoComplete="current-password"
        readOnly={codeNeeded}
      />
      {codeNeeded && (
        <Field
          label="Code from your authenticator app, or a recovery code"
          name="code"
          autoComplete="one-time-code"
          autoFocus
        />
      )}
      <SubmitButton pending={pending}>Sign in</SubmitButton>
      <p role="alert" className={message ? "rounded-md border-l-4 border-danger bg-danger-soft px-3 py-2 text-sm" : ""}>
        {message}
      </p>
    </form>
  );
}
