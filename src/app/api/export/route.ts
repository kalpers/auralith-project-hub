import { getDatabase } from "@/db";
import { getCurrentActor } from "@/http/current-actor";
import { limitRequest } from "@/http/rate-limits";
import { parseSearchAddress } from "@/http/search-address";
import { AppError } from "@/infrastructure/errors/app-error";
import { createRequestId, errorResponse } from "@/infrastructure/errors/error-response";
import { exportItems } from "@/modules/import-export/export-items";

export const dynamic = "force-dynamic";

/**
 * The CSV of the list the reader is looking at (17.1, Phase 19 D3): the filter and columns come from
 * the address, and the file is made on the server from what the reader can view. Nothing about
 * hidden items is said, and an oversized list is refused without a count (C1).
 */
export async function GET(request: Request) {
  let requestId = createRequestId();
  try {
    const actor = await getCurrentActor();
    requestId = actor?.requestId ?? requestId;
    limitRequest(request.headers, actor, { person: "export" });
    const search = new URL(request.url).searchParams;
    const address = parseSearchAddress(Object.fromEntries(search.entries()));
    const project = search.get("project");
    if (project !== null && !/^[A-Za-z]{2,10}$/.test(project)) throw new AppError("not_found");
    const result = await exportItems(getDatabase(), actor, {
      text: address.q ?? undefined,
      filterId: address.filter ?? undefined,
      columns: address.columns,
      projectKey: project?.toUpperCase(),
    });
    if (result.outcome === "error") throw new AppError("validation_failed");
    if (result.outcome === "too-many") {
      return Response.json(
        { error: { code: "too_many", message: `This list is too long to export. Narrow the filter to ${result.limit.toLocaleString("en-US")} items or fewer.`, requestId } },
        { status: 422 },
      );
    }
    return new Response(result.csv, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${result.fileName}"`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    return errorResponse(error, requestId);
  }
}
