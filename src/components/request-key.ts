/**
 * A fresh key that makes a retried submit safe (the same key is answered once). `crypto.randomUUID`
 * exists only on secure origins (HTTPS, localhost, 127.0.0.1), so opening the dev server by its
 * network address over plain HTTP needs this fallback, which builds a version 4 UUID from
 * `crypto.getRandomValues` (available everywhere).
 */
export function newRequestKey(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
