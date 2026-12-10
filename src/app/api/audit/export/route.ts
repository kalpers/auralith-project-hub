import { z } from "zod";

import { getDatabase } from "@/db";
import { getCurrentActor } from "@/http/current-actor";
import { limitRequest } from "@/http/rate-limits";
import { assertSameOrigin } from "@/http/request-origin";
import { createRequestId, errorResponse } from "@/infrastructure/errors/error-response";
import { exportAuditEvents, type AuditScope } from "@/modules/auditing/audit-log";
import { parseAuditFilter } from "@/modules/auditing/audit-rules";

export const dynamic = "force-dynamic";

const scopeInput = z.discriminatedUnion("scope", [
  z.object({ scope: z.literal("organization") }),
  z.object({ scope: z.literal("sbu"), sbuId: z.uuid() }),
]);

/** The audit log as CSV, with the screen's filters (Phase 20 D11). Sent from the screen's button. */
export async function POST(request: Request) {
  let requestId = createRequestId();
  try {
    assertSameOrigin(request.headers);
    const actor = await getCurrentActor();
    requestId = actor?.requestId ?? requestId;
    limitRequest(request.headers, actor, { person: "export" });
    const form = await request.formData();
    const value = (name: string) => {
      const entry = form.get(name);
      return typeof entry === "string" && entry !== "" ? entry.slice(0, 100) : undefined;
    };
    const input = scopeInput.parse({ scope: value("scope"), sbuId: value("sbuId") });
    const scope: AuditScope = input.scope === "sbu" ? { type: "sbu", sbuId: input.sbuId } : { type: "organization" };
    const parsed = parseAuditFilter(value);
    const filter = scope.type === "sbu" ? { ...parsed, sbuId: undefined } : parsed;
    const result = await exportAuditEvents(getDatabase(), actor, { scope, filter });
    if (result.outcome === "too-many") {
      return Response.json(
        {
          error: {
            code: "too_many",
            message: `Too many events to export. Narrow the filters to ${result.limit.toLocaleString("en-US")} or fewer.`,
            requestId,
          },
        },
        { status: 422 },
      );
    }
    const day = new Date().toISOString().slice(0, 10);
    return new Response(result.csv, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="audit-log-${day}.csv"`,
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox; frame-ancestors 'none'",
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    return errorResponse(error, requestId);
  }
}
