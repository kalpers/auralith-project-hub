import { confirmTwoStepAction, startTwoStepAction } from "@/app/account/actions";

import { ActionForm } from "./action-form";
import { Field } from "./fields";

export function TwoStepSetup() {
  return (
    <>
      <ActionForm action={startTwoStepAction} submit="Start setup">
        <Field
          label="Current password"
          name="currentPassword"
          type="password"
          autoComplete="current-password"
        />
      </ActionForm>
      <ActionForm action={confirmTwoStepAction} submit="Turn on two-step sign-in" hideWhenDone>
        <Field label="Code from your app" name="code" autoComplete="one-time-code" />
      </ActionForm>
    </>
  );
}
