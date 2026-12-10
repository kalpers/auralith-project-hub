import { getDatabase } from "@/db";
import { getCurrentActor } from "@/http/current-actor";
import { limitRequest } from "@/http/rate-limits";
import { assertSameOrigin } from "@/http/request-origin";
import { AppError } from "@/infrastructure/errors/app-error";
import { createRequestId, errorResponse } from "@/infrastructure/errors/error-response";
import { IMPORT_MAX_BYTES } from "@/modules/import-export/import-rules";
import { uploadImport } from "@/workflows/import-csv";

export const dynamic = "force-dynamic";

/**
 * Takes a CSV from the import form (17.2, Phase 19 C6): one file, 5 MB at most, read as text on the
 * server and kept only until the import ends. The origin is checked first, permission before the
 * file is read. Answers with the new import's ID, or the usual structured error.
 */
export async function POST(request: Request) {
  let requestId = createRequestId();
  try {
    assertSameOrigin(request.headers);
    const declared = Number(request.headers.get("content-length") ?? "0");
    if (declared > IMPORT_MAX_BYTES + 64 * 1024) throw new AppError("too_large");
    const actor = await getCurrentActor();
    requestId = actor?.requestId ?? requestId;
    limitRequest(request.headers, actor, { person: "import" });
    const form = await request.formData();
    const project = form.get("project");
    const file = form.get("file");
    if (typeof project !== "string" || !/^[A-Z]{2,10}$/.test(project) || !(file instanceof File)) {
      throw new AppError("validation_failed");
    }
    const { runId } = await uploadImport(getDatabase(), actor, {
      projectKey: project,
      bytes: new Uint8Array(await file.arrayBuffer()),
    });
    return Response.json({ runId }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    // The body may still be arriving; it is no longer wanted.
    void request.body?.cancel().catch(() => {});
    return errorResponse(error, requestId);
  }
}
