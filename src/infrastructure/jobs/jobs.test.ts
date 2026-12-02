import { expect, it } from "vitest";
import { z } from "zod";

import {
  defineJobKind,
  InvalidJobError,
  jobKindFor,
  jobRetryDelaySeconds,
  parseJobValue,
} from "./job-definitions";

const kinds = {
  "test.count": defineJobKind({
    input: z.strictObject({ itemIds: z.array(z.uuid()) }),
    cursor: z.strictObject({ after: z.int() }),
    result: z.strictObject({ changed: z.int() }),
    step: async () => ({ done: true, processed: 0, result: { changed: 0 } }),
  }),
};

it("finds a known kind and refuses unknown ones", () => {
  expect(jobKindFor(kinds, "test.count")).toBe(kinds["test.count"]);
  for (const name of ["test.other", "toString", "__proto__"]) {
    expect(() => jobKindFor(kinds, name)).toThrow(InvalidJobError);
  }
});

it("refuses input, cursors and results that fail their schema, naming which", () => {
  const kind = kinds["test.count"];
  expect(parseJobValue(kind.input, { itemIds: [] }, "invalid_input")).toEqual({ itemIds: [] });
  expect(() => parseJobValue(kind.input, { itemIds: ["x"] }, "invalid_input")).toThrow("invalid_input");
  expect(() => parseJobValue(kind.input, { itemIds: [], title: "Secret" }, "invalid_input")).toThrow();
  expect(() => parseJobValue(kind.cursor, { after: 1.5 }, "invalid_cursor")).toThrow("invalid_cursor");
  expect(() => parseJobValue(kind.result, {}, "invalid_result")).toThrow("invalid_result");
});

it("never puts the refused value in the error", () => {
  const kind = kinds["test.count"];
  let error: unknown;
  try {
    parseJobValue(kind.input, { itemIds: ["secret-value"] }, "invalid_input");
  } catch (caught) {
    error = caught;
  }
  expect(error).toBeInstanceOf(InvalidJobError);
  expect(String(error)).not.toContain("secret-value");
});

it("doubles the batch retry delay up to 10 minutes", () => {
  expect([1, 2, 3, 4, 7].map(jobRetryDelaySeconds)).toEqual([10, 20, 40, 80, 600]);
});
