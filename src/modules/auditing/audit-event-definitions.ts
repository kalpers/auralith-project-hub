import { z } from "zod";

const none = z.strictObject({});

/**
 * Every audit event and the details it may hold: IDs and small values only (Phase 1 D7).
 * Never names, titles, summaries, descriptions, comments, passwords, tokens or secrets.
 * Later phases add their events here.
 */
export const auditEventDefinitions = {
  "organization.created": none,
  "organization.name-changed": none,
  "organization.two-step-required": none,
  "organization.two-step-optional": none,
  "organization.admin-added": none,
  "organization.admin-removed": none,
  "auth.signed-in": z.strictObject({ twoStep: z.enum(["none", "code", "recovery-code"]) }),
  "auth.sign-in-failed": z.strictObject({ reason: z.enum(["password", "code"]) }),
  "auth.locked": none,
  "auth.unlocked": none,
  "auth.signed-out": none,
  "auth.sessions-ended": none,
  "auth.reset-requested": none,
  "auth.password-changed": none,
  "auth.password-reset": none,
  "auth.two-step-enabled": none,
  "auth.two-step-removed": none,
  "auth.recovery-codes-replaced": none,
  "users.invited": none,
  "users.invitation-accepted": none,
  "users.link-created": z.strictObject({
    purpose: z.enum(["invitation", "reset"]),
    delivery: z.enum(["email", "shown", "command"]),
  }),
  "users.name-changed": none,
  "users.email-changed": none,
  "users.deactivated": none,
  "users.reactivated": none,
  "users.anonymized": none,
} as const;

export type AuditEventName = keyof typeof auditEventDefinitions;
export type AuditDetails<E extends AuditEventName> = z.infer<(typeof auditEventDefinitions)[E]>;

export function parseAuditDetails(event: string, details: unknown): Record<string, unknown> {
  if (!Object.hasOwn(auditEventDefinitions, event)) throw new Error("Unknown audit event");
  return auditEventDefinitions[event as AuditEventName].parse(details);
}
