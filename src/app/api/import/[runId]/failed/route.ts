import { z } from "zod";

import { getDatabase } from "@/db";
import { getCurrentActor } from "@/http/current-actor";
import { limitRequest } from "@/http/rate-limits";
import { createRequestId, errorResponse } from "@/infrastructure/errors/error-response";
import { getFailedRows } from "@/workflows/import-csv";

export const dynamic = "force-dynamic";

/** The rows an import could not make, with what was wrong, for its starter or a project administrator (D19). */
export async function GET(request: Request, { params }: { params: Promise<{ runId: string }> }) {
  let requestId = createRequestId();
  try {
    const actor = await getCurrentActor();
    requestId = actor?.requestId ?? requestId;
    limitRequest(request.headers, actor);
    const file = await getFailedRows(getDatabase(), actor, z.uuid().parse((await params).runId));
    return new Response(file.csv, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${file.fileName}"`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    return errorResponse(error, requestId);
  }
}
