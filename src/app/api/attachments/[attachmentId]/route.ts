import { getDatabase } from "@/db";
import { getCurrentActor } from "@/http/current-actor";
import { limitRequest } from "@/http/rate-limits";
import { createRequestId, errorResponse } from "@/infrastructure/errors/error-response";
import { getFileStorage } from "@/infrastructure/files/file-storage";
import { downloadAttachment } from "@/modules/files/downloads";

export const dynamic = "force-dynamic";

/** Opens or downloads an attachment, checked on every request (10.1, Phase 11 D20, D21). */
async function answer(request: Request, { params }: { params: Promise<{ attachmentId: string }> }) {
  let requestId = createRequestId();
  try {
    const actor = await getCurrentActor();
    requestId = actor?.requestId ?? requestId;
    limitRequest(request.headers, actor);
    return await downloadAttachment(getDatabase(), getFileStorage(), actor, {
      attachmentId: (await params).attachmentId,
      download: new URL(request.url).searchParams.has("download"),
      method: request.method,
      headers: request.headers,
      signal: request.signal,
    });
  } catch (error) {
    const response = errorResponse(error, requestId);
    response.headers.set("Cache-Control", "no-store");
    return response;
  }
}

export { answer as GET, answer as HEAD };
