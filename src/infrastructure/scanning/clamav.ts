import { connect } from "node:net";

import { getScannerSettings } from "@/config/runtime";

/** True when clean, false when infected. Throws when it can't tell. */
export type Scanner = (body: AsyncIterable<Uint8Array>) => Promise<boolean>;

const IDLE_MS = 60_000;
const MAX_REPLY = 4096;

/** Anything but a plain OK or FOUND means the file wasn't checked. */
export function readClamavReply(reply: string): boolean {
  const text = reply.replace(/[\0\r\n]+$/, "");
  if (text === "stream: OK") return true;
  if (/^stream: .+ FOUND$/.test(text)) return false;
  throw new Error("The scanner gave no verdict");
}

/**
 * ClamAV's INSTREAM command (Phase 11 D10), ported from the Knowledge Hub: each chunk after its
 * length, then a length of zero.
 */
export function createClamavScanner({ host, port }: { host: string; port: number }): Scanner {
  return async (body) => {
    const socket = connect({ host, port });
    let reply = "";
    const finished = new Promise<string>((resolve, reject) => {
      socket.setTimeout(IDLE_MS, () => socket.destroy(new Error("The scanner didn't answer")));
      socket.on("data", (data) => {
        reply += data.toString("latin1");
        if (reply.length > MAX_REPLY) socket.destroy(new Error("The scanner said too much"));
      });
      socket.on("error", reject);
      socket.on("close", () => resolve(reply));
    });
    // Looked at below. Without this, failing while still sending would count as unhandled.
    finished.catch(() => {});
    const send = (data: Uint8Array) =>
      new Promise<void>((resolve, reject) => {
        if (socket.destroyed || reply) {
          resolve();
          return;
        }
        socket.write(data, (error) => (error ? reject(error) : resolve()));
      });
    try {
      await send(Buffer.from("zINSTREAM\0"));
      for await (const chunk of body) {
        // It answers early when it won't take more.
        if (socket.destroyed || reply) break;
        if (chunk.length === 0) continue;
        const length = Buffer.alloc(4);
        length.writeUInt32BE(chunk.length);
        await send(length);
        await send(chunk);
      }
      await send(Buffer.alloc(4));
      return readClamavReply(await finished);
    } finally {
      socket.destroy();
    }
  };
}

/** Undefined when scanning is off. */
export function getScanner(): Scanner | undefined {
  const settings = getScannerSettings();
  return settings && createClamavScanner(settings);
}
