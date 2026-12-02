import { expect, it } from "vitest";

import { hashRequest, type JsonValue } from "./request-hash";

it("ignores key order at every level", () => {
  expect(hashRequest({ a: 1, b: { c: [1, 2], d: null } })).toBe(
    hashRequest({ b: { d: null, c: [1, 2] }, a: 1 }),
  );
});

it.each([
  [{ a: 1 }, { a: "1" }],
  [{ a: [1, 2] }, { a: [2, 1] }],
  [{ a: null }, {}],
  [["a,b"], ["a", "b"]],
] as [JsonValue, JsonValue][])("tells %j from %j", (first, second) => {
  expect(hashRequest(first)).not.toBe(hashRequest(second));
});

it.each([new Map(), new Date(), undefined, Number.NaN, { a: undefined }])(
  "refuses input that is not plain JSON",
  (input) => {
    expect(() => hashRequest(input as unknown as JsonValue)).toThrow("plain JSON");
  },
);
