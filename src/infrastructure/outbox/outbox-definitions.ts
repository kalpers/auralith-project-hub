import type { z } from "zod";

/** Each event's strict payload schema. Payloads hold IDs only, never tokens, descriptions or comments. */
export type OutboxDefinitions = Record<string, z.ZodType<Record<string, unknown>>>;

export function parseOutboxPayload(
  definitions: OutboxDefinitions,
  event: string,
  payload: unknown,
): Record<string, unknown> {
  if (!Object.hasOwn(definitions, event)) throw new Error("Unknown outbox event");
  return definitions[event].parse(payload);
}
