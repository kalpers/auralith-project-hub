import { Readable } from "node:stream";

import { z } from "zod";

import { getDatabase } from "@/db";
import { getCurrentActor } from "@/http/current-actor";
import { AppError } from "@/infrastructure/errors/app-error";
import { createRequestId, errorResponse } from "@/infrastructure/errors/error-response";
import { getFileStorage } from "@/infrastructure/files/file-storage";
import { logger } from "@/infrastructure/logging/logger";
import { openPhoto } from "@/modules/organization/profiles";

export const dynamic = "force-dynamic";

/** A profile photo, for any signed-in person (Phase 17 C4). Authorized first, whatever the browser has. */
export async function GET(request: Request, { params }: { params: Promise<{ userId: string }> }) {
  let requestId = createRequestId();
  try {
    const actor = await getCurrentActor();
    requestId = actor?.requestId ?? requestId;
    const parsed = z.uuid().safeParse((await params).userId);
    // A malformed address looks the same as a missing photo.
    const photo = await openPhoto(getDatabase(), actor, parsed.success ? parsed.data : crypto.randomUUID());
    const tag = `"${photo.key}"`;
    const headers: Record<string, string> = {
      "Content-Type": photo.kind,
      "Content-Disposition": "inline",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox; frame-ancestors 'none'",
      "Cross-Origin-Resource-Policy": "same-origin",
      // Kept by this browser only, and asked about each time, as files are.
      "Cache-Control": "private, no-cache",
      ETag: tag,
    };
    if (request.headers.get("if-none-match")?.split(",").some((value) => value.trim().replace(/^W\//, "") === tag)) {
      return new Response(null, { status: 304, headers });
    }
    let body: Readable;
    try {
      body = await getFileStorage().read(photo.key);
    } catch (error) {
      logger.error("Reading a photo failed", { error });
      throw new AppError("storage_unavailable");
    }
    request.signal.addEventListener("abort", () => body.destroy(), { once: true });
    return new Response(Readable.toWeb(body) as ReadableStream, { status: 200, headers });
  } catch (error) {
    const response = errorResponse(error, requestId);
    response.headers.set("Cache-Control", "no-store");
    return response;
  }
}
