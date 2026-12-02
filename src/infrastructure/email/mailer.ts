import nodemailer from "nodemailer";

import type { EmailSettings } from "@/config/runtime";

export type Mailer = (
  message: { to: string; subject: string; text: string },
  signal: AbortSignal,
) => Promise<void>;

const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1"]);

/** Sends plain text. TLS is required unless the server is on this computer. */
export function createMailer(settings: EmailSettings): Mailer {
  return async (message, signal) => {
    signal.throwIfAborted();
    const transport = nodemailer.createTransport({
      host: settings.host,
      port: settings.port,
      secure: settings.secure,
      requireTLS: !settings.secure && !LOOPBACK.has(settings.host),
      auth: settings.user ? { user: settings.user, pass: settings.password } : undefined,
      connectionTimeout: 15_000,
      greetingTimeout: 15_000,
      socketTimeout: 30_000,
      disableFileAccess: true,
      disableUrlAccess: true,
    });
    const abort = () => transport.close();
    signal.addEventListener("abort", abort, { once: true });
    try {
      await transport.sendMail({ from: settings.from, ...message });
    } finally {
      signal.removeEventListener("abort", abort);
      transport.close();
    }
  };
}
