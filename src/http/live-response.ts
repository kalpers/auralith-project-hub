import { z } from "zod";

import { getEnv } from "@/config/env";
import { getDatabase } from "@/db";
import { AppError } from "@/infrastructure/errors/app-error";
import { createRequestId, errorResponse } from "@/infrastructure/errors/error-response";
import { getLiveHub, openLiveTopic } from "@/modules/live-updates/live-hub";

import { getCurrentActor } from "./current-actor";
import { limitRequest } from "./rate-limits";

const query = z.union([
  z.strictObject({ project: z.uuid() }),
  z.strictObject({ item: z.uuid() }),
  // A person's own dashboards (Phase 16 D30).
  z.strictObject({ user: z.literal("me") }),
]);

/**
 * A server-sent event stream for a project's list or an item's screen (D17). Access is checked
 * when it opens, and again by the hub before every event. Missing and hidden answer the same 404.
 */
export async function liveResponse(request: Request): Promise<Response> {
  const actor = await getCurrentActor();
  const requestId = actor?.requestId ?? createRequestId();
  const encoder = new TextEncoder();
  try {
    limitRequest(request.headers, actor, { person: "live-connection" });
    const parsed = query.safeParse(Object.fromEntries(new URL(request.url).searchParams));
    // A malformed address looks the same as a missing project or item.
    if (!parsed.success) throw new AppError("not_found");
    const topic = await openLiveTopic(
      getDatabase(),
      actor,
      "project" in parsed.data
        ? { projectId: parsed.data.project }
        : "item" in parsed.data
          ? { itemId: parsed.data.item }
          : { user: true },
    );
    const hub = getLiveHub(getDatabase(), getEnv().DATABASE_URL);
    await hub.start();
    if (!hub.hasRoom(actor!.sessionId)) throw new AppError("conflict");

    let id: string | undefined;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        id = hub.add({
          userId: actor!.userId,
          sessionId: actor!.sessionId,
          topic,
          write: (text) => controller.enqueue(encoder.encode(text)),
          end: () => controller.close(),
        });
        // Tells the browser it is listening; it refetches after any gap (D19).
        controller.enqueue(encoder.encode("retry: 3000\n: open\n\n"));
        request.signal.addEventListener("abort", () => {
          if (id) hub.remove(id);
          try {
            controller.close();
          } catch {
            // Already closed.
          }
        });
      },
      cancel() {
        if (id) hub.remove(id);
      },
    });
    return new Response(stream, {
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-store, no-transform",
        "x-accel-buffering": "no",
      },
    });
  } catch (error) {
    return errorResponse(error, requestId);
  }
}
