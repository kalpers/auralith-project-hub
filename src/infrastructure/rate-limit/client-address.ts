import { trustedProxyHops } from "@/config/runtime";

/**
 * The client's network address from X-Forwarded-For (Phase 20 D13, as amended). Next.js fills the
 * header from the socket only when a request arrives without one, and each trusted proxy appends
 * the address it saw. So the client is the entry `hops` places from the right, or the last entry
 * with no proxy. With no proxy, only someone on this machine can choose the address, because the
 * web process listens on 127.0.0.1.
 */
export function addressFrom(forwardedFor: string | null, hops: number): string | undefined {
  const entries = (forwardedFor ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");
  const address = entries[entries.length - Math.max(hops, 1)];
  return address ? normalize(address) : undefined;
}

/** "::ffff:127.0.0.1" and "127.0.0.1" are one client. Ports and brackets are dropped. */
function normalize(address: string): string {
  const bare = address.replace(/^\[([^\]]+)\](:\d+)?$/, "$1").replace(/^(\d+\.\d+\.\d+\.\d+):\d+$/, "$1");
  return bare.replace(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i, "$1").toLowerCase().slice(0, 45);
}

export function clientAddress(headers: Headers): string | undefined {
  return addressFrom(headers.get("x-forwarded-for"), trustedProxyHops());
}
