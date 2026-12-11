import type { Database } from "@/db";
import type { OutboxHandlers } from "@/infrastructure/outbox/dispatch-outbox";

import { codeHostEventDefinitions } from "./code-host-event-definitions";
import { processDelivery } from "./deliveries";
import type { GitHubClient } from "./github-client";
import { refreshInstallations, syncRepository } from "./sync";

/**
 * Handlers for the GitHub integration's outbox events (Phase 23 D4, D5, D22). They run only while the
 * integration is on; with it off, events wait. A GitHub failure is retried by the outbox.
 */
export function createCodeHostHandlers(database: Database, client: GitHubClient): OutboxHandlers {
  const definitions = codeHostEventDefinitions;
  return {
    "code-hosts.delivery-received": async ({ payload, signal }) => {
      const { deliveryId } = definitions["code-hosts.delivery-received"].parse(payload);
      await processDelivery(database, client, deliveryId, signal);
    },
    "code-hosts.sync-repository": async ({ payload, signal }) => {
      const { repositoryId } = definitions["code-hosts.sync-repository"].parse(payload);
      await syncRepository(database, client, repositoryId, signal);
    },
    "code-hosts.refresh-installations": async ({ organizationId, signal }) => {
      await refreshInstallations(database, client, organizationId, signal);
    },
  };
}
