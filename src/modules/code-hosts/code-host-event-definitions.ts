import { z } from "zod";

/**
 * The GitHub integration's outbox events (Phase 23 D4, D5, D22). They carry IDs only. Their handlers
 * may call GitHub, which background job steps must not, so this work runs from the outbox.
 */
export const codeHostEventDefinitions = {
  /** A stored webhook delivery to link to items. */
  "code-hosts.delivery-received": z.strictObject({ deliveryId: z.uuid() }),
  /** A repository's catch-up: on connecting, and "Sync again". */
  "code-hosts.sync-repository": z.strictObject({ repositoryId: z.uuid() }),
  /** Read the App's installations and repositories again ("Refresh from GitHub"). */
  "code-hosts.refresh-installations": z.strictObject({}),
};

export const CODE_HOST_EVENTS = Object.keys(codeHostEventDefinitions) as (keyof typeof codeHostEventDefinitions)[];
