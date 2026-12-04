import { Readable } from "node:stream";

import { z } from "zod";

import type { Database } from "@/db";
import { AppError } from "@/infrastructure/errors/app-error";
import type { FileStorageService } from "@/infrastructure/files/file-storage";
import { logger } from "@/infrastructure/logging/logger";
import type { Actor } from "@/modules/permissions/authorize";

import { openAttachment } from "./attachments";
import { fileHeaders, readRange } from "./file-rules";

/**
 * An attachment, or part of it (Phase 11 D20, D21), ported from the Knowledge Hub. Authorized first,
 * whatever the browser already has; through the web process, never a link to storage.
 */
export async function downloadAttachment(
  database: Database,
  storage: FileStorageService,
  actor: Actor | null,
  input: { attachmentId: string; download: boolean; method: string; headers: Headers; signal?: AbortSignal },
): Promise<Response> {
  const parsed = z.uuid().safeParse(input.attachmentId);
  // A malformed address looks the same as a missing attachment.
  const file = await openAttachment(database, actor, parsed.success ? parsed.data : crypto.randomUUID());
  const headers = fileHeaders(file, input.download);

  const known = input.headers.get("if-none-match");
  if (known?.split(",").some((tag) => tag.trim().replace(/^W\//, "") === headers.ETag)) {
    return new Response(null, { status: 304, headers });
  }
  const condition = input.headers.get("if-range");
  const range =
    condition === null || condition === headers.ETag ? readRange(input.headers.get("range"), file.size) : undefined;
  if (range === "unsatisfiable") {
    return new Response(null, {
      status: 416,
      headers: { ...headers, "Content-Range": `bytes */${file.size}` },
    });
  }
  headers["Content-Length"] = String(range ? range.end - range.start + 1 : file.size);
  if (range) headers["Content-Range"] = `bytes ${range.start}-${range.end}/${file.size}`;
  const status = range ? 206 : 200;
  if (input.method === "HEAD") return new Response(null, { status, headers });

  let body: Readable;
  try {
    body = await storage.read(file.key, range);
  } catch (error) {
    logger.error("Reading a file failed", { error });
    throw new AppError("storage_unavailable");
  }
  // Someone who leaves may never start reading, so the file is closed for them.
  const close = () => body.destroy();
  if (input.signal?.aborted) close();
  input.signal?.addEventListener("abort", close, { once: true });
  return new Response(Readable.toWeb(body) as ReadableStream, { status, headers });
}
