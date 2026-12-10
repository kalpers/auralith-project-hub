import { getDatabase } from "@/db";
import { getCurrentActor } from "@/http/current-actor";
import { limitRequest } from "@/http/rate-limits";
import { assertSameOrigin } from "@/http/request-origin";
import { createRequestId, errorResponse } from "@/infrastructure/errors/error-response";
import { getFileStorage } from "@/infrastructure/files/file-storage";
import { getScanner } from "@/infrastructure/scanning/clamav";
import { setMyPhoto } from "@/modules/organization/profiles";

export const dynamic = "force-dynamic";

/** The person's own photo as the request body (Phase 17 D14). The origin is checked first. */
export async function POST(request: Request) {
  let requestId = createRequestId();
  try {
    assertSameOrigin(request.headers);
    const actor = await getCurrentActor();
    requestId = actor?.requestId ?? requestId;
    limitRequest(request.headers, actor, { person: "upload" });
    const result = await setMyPhoto(
      getDatabase(),
      { storage: getFileStorage(), scanner: getScanner() },
      actor,
      request.body ?? new Blob().stream(),
    );
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    void request.body?.cancel().catch(() => {});
    return errorResponse(error, requestId);
  }
}
