import { liveResponse } from "@/http/live-response";

export const dynamic = "force-dynamic";

/** Live updates for a project's list (`?project=`) or an item's screen (`?item=`) (Phase 5 D17). */
export function GET(request: Request) {
  return liveResponse(request);
}
