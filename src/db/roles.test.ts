import { createHash, createHmac, pbkdf2Sync } from "node:crypto";

import { expect, it } from "vitest";

import { scramVerifier } from "./roles";

it("makes a SCRAM-SHA-256 verifier PostgreSQL accepts, without the password in it (D19)", () => {
  const salt = Buffer.alloc(16, 7);
  const verifier = scramVerifier("runtime password", salt);
  const [, iterations, saltText, stored, server] = /^SCRAM-SHA-256\$(\d+):([^$]+)\$([^:]+):(.+)$/.exec(verifier)!;
  expect(Number(iterations)).toBe(4096);
  expect(Buffer.from(saltText, "base64")).toEqual(salt);
  const salted = pbkdf2Sync("runtime password", salt, 4096, 32, "sha256");
  const clientKey = createHmac("sha256", salted).update("Client Key").digest();
  expect(stored).toBe(createHash("sha256").update(clientKey).digest("base64"));
  expect(server).toBe(createHmac("sha256", salted).update("Server Key").digest("base64"));
  expect(verifier).not.toContain("runtime password");
  // A fresh salt each time.
  expect(scramVerifier("runtime password")).not.toBe(scramVerifier("runtime password"));
});
