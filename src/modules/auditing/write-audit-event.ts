import { auditEvents } from "@/db/schema";
import type { Transaction } from "@/infrastructure/transactions/with-transaction";

import { parseAuditDetails, type AuditDetails, type AuditEventName } from "./audit-event-definitions";

export type AuditActor = { type: "system" } | { type: "user"; userId: string };

/** Many events of one kind in one statement, for commands that change many records at once. */
export async function writeAuditEvents<E extends AuditEventName>(
  tx: Transaction,
  input: {
    organizationId: string;
    event: E;
    actor: AuditActor;
    requestId?: string;
    /** Set for every event about an SBU, its groups or its projects (Phase 4 D23). */
    sbuId?: string | null;
    targets: { type: string; id: string; details: AuditDetails<E> }[];
  },
): Promise<void> {
  if (input.targets.length === 0) return;
  await tx.insert(auditEvents).values(
    input.targets.map((target) => ({
      organizationId: input.organizationId,
      event: input.event,
      actorType: input.actor.type,
      actorUserId: input.actor.type === "user" ? input.actor.userId : null,
      sbuId: input.sbuId ?? null,
      targetType: target.type,
      targetId: target.id,
      details: parseAuditDetails(input.event, target.details),
      requestId: input.requestId,
    })),
  );
}

/** Records one event in the caller's transaction, so it commits or rolls back with the change. */
export async function writeAuditEvent<E extends AuditEventName>(
  tx: Transaction,
  input: {
    organizationId: string;
    event: E;
    actor: AuditActor;
    target: { type: string; id: string };
    details: AuditDetails<E>;
    sbuId?: string | null;
    requestId?: string;
  },
): Promise<void> {
  await writeAuditEvents(tx, {
    organizationId: input.organizationId,
    event: input.event,
    actor: input.actor,
    sbuId: input.sbuId,
    requestId: input.requestId,
    targets: [{ ...input.target, details: input.details }],
  });
}
