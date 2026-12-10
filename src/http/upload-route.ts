import { z } from "zod";

import { getDatabase } from "@/db";
import { getCurrentActor } from "@/http/current-actor";
import { limitRequest } from "@/http/rate-limits";
import { assertSameOrigin } from "@/http/request-origin";
import { createRequestId, errorResponse } from "@/infrastructure/errors/error-response";
import { getFileStorage } from "@/infrastructure/files/file-storage";
import { getScanner } from "@/infrastructure/scanning/clamav";
import { uploadAttachment, type UploadTarget } from "@/modules/files/attachments";
import { fileNameInput } from "@/modules/files/file-rules";

const query = z.object({
  name: fileNameInput,
  unnamed: z.boolean(),
  declaredSize: z.int().nonnegative().optional(),
});

/**
 * One file as the request body, its name in the address (Phase 11 D6). The origin is checked before
 * anything else, and permission before the body is read. Routes stay thin: the rest is the command.
 */
export async function handleUpload(request: Request, target: UploadTarget): Promise<Response> {
  let requestId = createRequestId();
  try {
    assertSameOrigin(request.headers);
    const actor = await getCurrentActor();
    requestId = actor?.requestId ?? requestId;
    limitRequest(request.headers, actor, { person: "upload" });
    const search = new URL(request.url).searchParams;
    const size = request.headers.get("content-length");
    const upload = query.parse({
      name: search.get("name"),
      unnamed: search.get("unnamed") === "1",
      declaredSize: size === null ? undefined : Number(size),
    });
    z.uuid().parse("itemId" in target ? target.itemId : target.projectId);
    const attachment = await uploadAttachment(
      getDatabase(),
      { storage: getFileStorage(), scanner: getScanner() },
      actor,
      { target, ...upload, body: request.body ?? new Blob().stream() },
    );
    return Response.json({ attachment }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    // The body may still be arriving; it is no longer wanted.
    void request.body?.cancel().catch(() => {});
    return errorResponse(error, requestId);
  }
}
