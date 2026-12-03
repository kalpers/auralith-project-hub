"use client";

import { usePathname } from "next/navigation";

import { requestAccessAction } from "@/app/items/actions";
import { MAX_NOTE } from "@/modules/work-items/item-rules";

import { ActionForm } from "./action-form";
import { TextArea } from "./fields";

/** Asks for access to the item at this address (12.7, D25). */
export function RequestAccessForm() {
  const pathname = usePathname();
  const key = decodeURIComponent(pathname.split("/").at(-1) ?? "");
  return (
    <ActionForm action={requestAccessAction} submit="Request access" hideWhenDone>
      <input type="hidden" name="key" value={key} />
      <TextArea
        label="Note (optional)"
        name="note"
        maxLength={MAX_NOTE}
        hint="Say why you need it. The people who manage access will see this."
      />
    </ActionForm>
  );
}
