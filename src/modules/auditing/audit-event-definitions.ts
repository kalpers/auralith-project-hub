import { z } from "zod";

const none = z.strictObject({});

/**
 * Every audit event and the details it may hold: IDs and small values only (Phase 1 D7).
 * Never names, titles, summaries, descriptions, comments, passwords, tokens or secrets.
 * Later phases add their events here.
 */
export const auditEventDefinitions = {
  "organization.created": none,
} as const;

export type AuditEventName = keyof typeof auditEventDefinitions;
export type AuditDetails<E extends AuditEventName> = z.infer<(typeof auditEventDefinitions)[E]>;

export function parseAuditDetails(event: string, details: unknown): Record<string, unknown> {
  if (!Object.hasOwn(auditEventDefinitions, event)) throw new Error("Unknown audit event");
  return auditEventDefinitions[event as AuditEventName].parse(details);
}
