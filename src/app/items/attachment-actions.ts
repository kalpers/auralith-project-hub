"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { getDatabase } from "@/db";
import { runCall } from "@/http/run-action";
import { discardPendingAttachment, removeAttachment } from "@/modules/files/attachments";

const uuid = z.uuid();

/** Removes an attachment from its item (Phase 11 D12, D14). Hidden and missing are the same. */
export async function removeAttachmentAction(input: { attachmentId: string }) {
  return runCall(
    async (actor) => {
      await removeAttachment(getDatabase(), actor, { attachmentId: uuid.parse(input.attachmentId) });
      revalidatePath("/", "layout");
      return { removed: true };
    },
    {
      not_found: "This attachment was already removed, or you can no longer see it.",
      forbidden: "You can remove only files you attached, unless you may delete items here.",
    },
  );
}

/** Drops a file added on the create form before the item was made (D18). */
export async function discardPendingAttachmentAction(input: { attachmentId: string }) {
  return runCall(async (actor) => {
    await discardPendingAttachment(getDatabase(), actor, { attachmentId: uuid.parse(input.attachmentId) });
    return { removed: true };
  });
}
