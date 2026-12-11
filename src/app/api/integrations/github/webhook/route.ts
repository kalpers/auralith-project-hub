import { getGitHubSettings } from "@/config/runtime";
import { getDatabase } from "@/db";
import { AppError } from "@/infrastructure/errors/app-error";
import { createRequestId, errorResponse } from "@/infrastructure/errors/error-response";
import { logger } from "@/infrastructure/logging/logger";
import { enforceLimit } from "@/infrastructure/rate-limit/rate-limit";
import { MAX_WEBHOOK_BYTES } from "@/modules/code-hosts/code-host-rules";
import { receiveDelivery } from "@/modules/code-hosts/deliveries";

export const dynamic = "force-dynamic";

/** The body, refused past the limit before it is all read (D23). */
async function readBody(request: Request): Promise<Uint8Array> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_WEBHOOK_BYTES) throw new AppError("too_large");
  if (!request.body) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = request.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_WEBHOOK_BYTES) {
      await reader.cancel();
      throw new AppError("too_large");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/**
 * GitHub's webhook receiver (Phase 23 C2, D4, D23), the one route that needs no sign-in: it accepts
 * only bodies signed with the webhook secret, and is not found while the integration is off. It
 * stores what it needs and answers at once; linking happens after the reply.
 */
export async function POST(request: Request) {
  const requestId = createRequestId();
  try {
    const settings = getGitHubSettings();
    if (!settings) throw new AppError("not_found");
    // One limit for all of GitHub, which sends from many shared addresses.
    enforceLimit("code-host-webhook", { address: "github" });
    const body = await readBody(request);
    const outcome = await receiveDelivery(getDatabase(), settings.webhookSecret, {
      event: request.headers.get("x-github-event"),
      deliveryId: request.headers.get("x-github-delivery"),
      signature: request.headers.get("x-hub-signature-256"),
      body,
    });
    return Response.json({ outcome }, { status: outcome === "queued" ? 202 : 200 });
  } catch (error) {
    if (error instanceof AppError && error.code === "unauthenticated") {
      // Never the body or its headers' values.
      logger.warn("GitHub webhook signature refused", { requestId });
    }
    return errorResponse(error, requestId);
  }
}
