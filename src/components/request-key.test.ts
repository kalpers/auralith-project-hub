import { afterEach, describe, expect, it, vi } from "vitest";

import { newRequestKey } from "./request-key";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe("newRequestKey", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("makes a version 4 UUID where randomUUID exists", () => {
    expect(newRequestKey()).toMatch(UUID);
  });

  it("still makes one on a plain-HTTP network address, where randomUUID is missing", () => {
    vi.stubGlobal("crypto", { getRandomValues: crypto.getRandomValues.bind(crypto) });
    const keys = new Set(Array.from({ length: 50 }, () => newRequestKey()));
    expect(keys.size).toBe(50);
    for (const key of keys) expect(key).toMatch(UUID);
  });
});
