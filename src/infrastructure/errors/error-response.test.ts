import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";

import { AppError, ERROR_CODES, type ErrorCode } from "./app-error";
import { createRequestId, errorResponse } from "./error-response";

afterEach(() => vi.restoreAllMocks());

it.each(Object.keys(ERROR_CODES).filter((code) => code !== "internal_error") as ErrorCode[])(
  "maps %s",
  async (code) => {
    const response = errorResponse(new AppError(code), "r1");
    expect(response.status).toBe(ERROR_CODES[code].status);
    expect(await response.json()).toEqual({
      error: { code, message: ERROR_CODES[code].message, requestId: "r1" },
    });
  },
);

it("maps a validation error without its details", async () => {
  const { error } = z.object({ secretField: z.string() }).safeParse({});
  const response = errorResponse(error, "r1");
  expect(response.status).toBe(400);
  expect(await response.text()).not.toContain("secretField");
});

it("reveals nothing about an unknown error, and logs it once", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const response = errorResponse(new Error("select secret from users"), "r1");
  expect(response.status).toBe(500);
  expect(await response.json()).toEqual({
    error: { code: "internal_error", message: "Something went wrong.", requestId: "r1" },
  });
  expect(log).toHaveBeenCalledOnce();
  expect(log.mock.calls[0][0]).not.toContain("secret");
});

it("makes a different request ID each time", () => {
  expect(createRequestId()).not.toBe(createRequestId());
});
