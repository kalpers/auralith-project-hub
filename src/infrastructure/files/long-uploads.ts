import { subscribe } from "node:diagnostics_channel";
import type { Server } from "node:http";

const HOUR_MS = 60 * 60 * 1000;

/**
 * Node ends any request that takes over five minutes to arrive, and Next.js has no setting for it.
 * A large file on a slow connection takes longer (Phase 11 D6). Headers still have a minute.
 */
export function allowLongUploads(): void {
  subscribe("http.server.request.start", (message) => {
    const { server } = message as { server: Server };
    if (server.requestTimeout !== HOUR_MS) server.requestTimeout = HOUR_MS;
  });
}
