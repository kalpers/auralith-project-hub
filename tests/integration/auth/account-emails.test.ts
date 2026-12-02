import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";

import { and, eq, isNull, sql } from "drizzle-orm";
import { SMTPServer } from "smtp-server";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

import { getDatabase } from "@/db";
import { accountLinks, auditEvents, outboxEvents, users } from "@/db/schema";
import { createMailer } from "@/infrastructure/email/mailer";
import { dispatchOutbox } from "@/infrastructure/outbox/dispatch-outbox";
import { requestReset } from "@/modules/auth/account";
import { createAccountEmailHandlers } from "@/modules/auth/account-emails";
import { accountEventDefinitions } from "@/modules/auth/account-events";
import { completeLink } from "@/modules/auth/account-links";
import { sendTestEmail } from "@/modules/organization/settings";
import { createResetLink, inviteUser } from "@/modules/organization/users";
import type { Actor } from "@/modules/permissions/authorize";

import { actorFor, createUser, loadUser } from "../../helpers/accounts";

let server: SMTPServer;
let port: number;
let refuse = false;
let received: { to: string[]; text: string }[] = [];
let admin: Actor;
let logs: string[] = [];

beforeAll(async () => {
  server = new SMTPServer({
    disabledCommands: ["AUTH", "STARTTLS"],
    logger: false,
    onData(stream, session, callback) {
      let body = "";
      stream.on("data", (chunk: Buffer) => (body += chunk.toString("utf8")));
      stream.on("end", () => {
        if (refuse) return callback(new Error("refused by test server"));
        // Undo quoted-printable.
        const text = body
          .replace(/=\r\n/g, "")
          .replace(/=([0-9A-F]{2})/g, (_match, hex: string) =>
            String.fromCharCode(parseInt(hex, 16)),
          );
        received.push({ to: session.envelope.rcptTo.map(({ address }) => address), text });
        callback();
      });
    },
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.server.address() as AddressInfo).port;
  admin = await actorFor(await createUser({ admin: true }));
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

beforeEach(async () => {
  await getDatabase().delete(outboxEvents);
  refuse = false;
  received = [];
  logs = [];
  const capture = (line: string) => void logs.push(line);
  vi.spyOn(console, "error").mockImplementation(capture);
  vi.spyOn(console, "log").mockImplementation(capture);
});
afterEach(() => vi.restoreAllMocks());

const deliver = () =>
  dispatchOutbox(
    getDatabase(),
    accountEventDefinitions,
    createAccountEmailHandlers(
      getDatabase(),
      createMailer({ host: "127.0.0.1", port, secure: false, from: "app@example.com" }),
    ),
  );
const invite = () =>
  inviteUser(getDatabase(), admin, {
    email: `${randomUUID()}@example.com`,
    name: "New Person",
    delivery: "email",
    emailEnabled: true,
  });
const tokenIn = (text: string) => /#([\w-]{43})/.exec(text)![1];

it("emails an invitation that works, leaving no token behind", async () => {
  const { userId, link } = await invite();
  expect(link).toBeUndefined();
  await deliver();
  expect(received).toHaveLength(1);
  expect(received[0].to).toEqual([(await loadUser(userId)).email]);
  const token = tokenIn(received[0].text);

  const stored = JSON.stringify([
    await getDatabase().select().from(outboxEvents),
    await getDatabase().select().from(auditEvents),
    await getDatabase().select().from(accountLinks),
    logs,
  ]);
  expect(stored).not.toContain(token);
  await completeLink(getDatabase(), {
    purpose: "invitation",
    token,
    password: "another good passphrase",
    emailEnabled: true,
    requestId: randomUUID(),
  });
  expect((await loadUser(userId)).status).toBe("active");
});

it("retries after a failure with a new link, keeping the server's message out of the log", async () => {
  const { userId } = await invite();
  refuse = true;
  await deliver();
  expect(received).toHaveLength(0);
  expect(logs.join()).toContain("Outbox delivery failed");
  expect(logs.join()).not.toMatch(/refused by test server|@example/);

  refuse = false;
  await getDatabase()
    .update(outboxEvents)
    .set({ availableAt: sql`clock_timestamp()` });
  await deliver();
  expect(received).toHaveLength(1);
  const open = await getDatabase()
    .select()
    .from(accountLinks)
    .where(and(eq(accountLinks.userId, userId), isNull(accountLinks.cancelledAt)));
  expect(open).toHaveLength(1);
});

it("sends nothing to someone whose state changed before delivery", async () => {
  const { userId } = await invite();
  await getDatabase().update(users).set({ status: "deactivated" }).where(eq(users.id, userId));
  await deliver();
  expect(received).toHaveLength(0);
});

it("emails a reset that lasts an hour", async () => {
  const user = await createUser();
  await requestReset(getDatabase(), {
    email: user.email,
    emailEnabled: true,
    requestId: randomUUID(),
  });
  await deliver();
  expect(received[0].text).toContain("/reset/complete#");
  const [link] = await getDatabase()
    .select()
    .from(accountLinks)
    .where(eq(accountLinks.userId, user.id));
  expect((link.expiresAt.getTime() - Date.now()) / 60_000).toBeCloseTo(60, 0);
});

it("tells the user by email when an admin makes a reset link, without the link", async () => {
  const user = await createUser();
  const { link } = await createResetLink(getDatabase(), admin, {
    userId: user.id,
    delivery: "shown",
    emailEnabled: true,
  });
  await deliver();
  expect(received[0].to).toEqual([user.email]);
  expect(received[0].text).toContain("administrator made a password reset link");
  expect(received[0].text).not.toContain(link!.split("#")[1]);
});

it("sends a test email", async () => {
  await sendTestEmail(getDatabase(), admin, true);
  await deliver();
  expect(received[0].text).toContain("is working");
});

it("requires TLS from a server that isn't on this computer", async () => {
  // This name reaches the same test server, which offers no TLS.
  const send = createMailer({
    host: "0.0.0.0",
    port,
    secure: false,
    from: "app@example.com",
  });
  await expect(
    send({ to: "a@example.com", subject: "x", text: "x" }, AbortSignal.timeout(5000)),
  ).rejects.toThrow();
  expect(received).toHaveLength(0);
});
