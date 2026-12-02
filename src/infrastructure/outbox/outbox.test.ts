import { expect, it } from "vitest";
import { z } from "zod";

import { parseOutboxPayload } from "./outbox-definitions";
import { retryDelaySeconds } from "./retry-policy";

const definitions = { "test.sent": z.strictObject({ itemId: z.uuid() }) };
const itemId = "7d0f6f0e-6f0c-4a53-9d8d-0a4f3cf7f1c1";

it("accepts a valid payload", () => {
  expect(parseOutboxPayload(definitions, "test.sent", { itemId })).toEqual({ itemId });
});

it("refuses unknown events and fields", () => {
  expect(() => parseOutboxPayload(definitions, "test.other", { itemId })).toThrow("Unknown");
  expect(() => parseOutboxPayload(definitions, "toString", {})).toThrow("Unknown");
  expect(() => parseOutboxPayload(definitions, "test.sent", { itemId, token: "x" })).toThrow();
});

it("doubles the retry delay up to an hour", () => {
  expect([1, 2, 3, 7, 8].map(retryDelaySeconds)).toEqual([30, 60, 120, 1920, 3600]);
});
